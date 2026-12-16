"""Browser smoke/regression checks against a dedicated local test service.

Start the backend with a disposable GOCOACH_DB, then:
  python scripts/test_browser.py --url http://127.0.0.1:8766 --browser /usr/bin/chromium

Requires Playwright. No browser/model download is performed by this script.
Creates synthetic games, exercises them, and deletes only those created games.
Puzzle attempts and the profile remain in the dedicated test database.
"""
import argparse
import asyncio
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlparse
from uuid import uuid4

from playwright.async_api import Error as PlaywrightError, async_playwright, expect


async def run(args):
    if urlparse(args.url).hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise SystemExit("Use a dedicated localhost test service; this smoke test writes synthetic data.")
    artifacts = Path(args.artifacts).resolve()
    artifacts.mkdir(parents=True, exist_ok=True)
    created, checks, errors, console_errors = [], [], [], []
    completed = False
    prefix = "浏览器验收-" + uuid4().hex[:6]
    token = os.environ.get("GOCOACH_TOKEN", "")
    async with async_playwright() as pw:
        try:
            browser = await pw.chromium.launch(executable_path=args.browser, headless=True, args=["--no-sandbox"])
        except (PlaywrightError, OSError) as exc:
            report = {"status": "blocked", "checks": [], "page_errors": [],
                      "reason": "Real browser could not start. No browser or visual checks were performed.",
                      "diagnostic": str(exc)[:1800]}
            (artifacts / "browser-results.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            print(json.dumps(report, ensure_ascii=False, indent=2))
            return False
        context = await browser.new_context(viewport={"width": 1365, "height": 1000}, accept_downloads=True)
        if token:
            await context.add_init_script("localStorage.setItem('go-coach-token', " + json.dumps(token) + ");")
            await context.set_extra_http_headers({"Authorization": "Bearer " + token})
        page = await context.new_page()
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        page.on("dialog", lambda dialog: dialog.accept())

        async def request(path, method="GET", data=None):
            response = await context.request.fetch(args.url + "/api/v1" + path, method=method, data=data)
            assert response.ok, (path, response.status, await response.text())
            return await response.json()

        async def navigate(route, ready="h1"):
            await page.goto(args.url + "/#" + route)
            await expect(page.locator(ready)).to_be_visible()

        async def point(canvas_id, x, y, size=9):
            canvas = page.locator(canvas_id)
            await expect(canvas).to_be_visible()
            width = (await canvas.bounding_box())["width"]
            pad, cell = width * 0.065, width * 0.87 / (size - 1)
            await canvas.click(position={"x": pad + x * cell, "y": pad + y * cell})

        async def play(x, y):
            await point("#board", x, y)
            async with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/moves")):
                await page.get_by_role("button", name="确认落子", exact=True).click()
            await expect(page.locator("#modal")).not_to_be_visible()
            await page.wait_for_timeout(80)

        async def no_overflow(label):
            overflow = await page.evaluate("document.documentElement.scrollWidth > window.innerWidth + 1")
            assert not overflow, f"Horizontal overflow on {label}"
            checks.append("layout:" + label)

        try:
            health = await request("/health")
            assert not health["engine"]["available"], "Run this fixture without a real KataGo model."
            await navigate("settings", 'form[data-form="profile"]')
            await page.locator("#nickname").fill("小棋手")
            await page.locator('input[name="guardian_consent"]').check()
            async with page.expect_response(lambda r: r.request.method == "PUT" and r.url.endswith("/profile")):
                await page.get_by_role("button", name="保存家庭设置", exact=True).click()
            assert (await request("/profile"))["guardian_consent"]
            checks.append("guardian consent saved through UI")

            await navigate("games")
            await page.locator('[data-action="create-modal"]').click()
            await page.locator("#game-title").fill(prefix + " · 数气与提子")
            await page.locator("#game-size").select_option("9")
            async with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/games")) as response:
                await page.get_by_role("button", name="摆好棋盘", exact=True).click()
            manual = (await (await response.value).json())["id"]
            created.append(manual)
            await expect(page.locator("#board")).to_be_visible()
            await play(0, 1)
            await play(0, 0)
            await play(1, 0)
            assert (await request("/games/" + manual))["state"]["captures"]["B"] == 1
            async with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/undo")):
                await page.locator('[data-action="undo"]').click()
            await expect(page.locator(".move-position")).to_have_text("第 2 / 2 手")
            assert (await request("/games/" + manual))["state"]["board"][0][0] == "W"
            await play(1, 0)
            checks.append("manual play, capture and undo use legal board state")

            await page.locator('[data-action="ai-move"]').click()
            await expect(page.locator("#toast")).to_contain_text("KataGo")
            await expect(page.locator('[data-action="ai-move"]')).to_have_text("请引擎走一步")
            await expect(page.locator('[data-action="ai-move"]')).to_be_enabled()
            checks.append("missing engine gives an honest error and restores button")

            await page.locator('[data-action="jump"][data-turn="2"]').first.click()
            await expect(page.locator(".move-position")).to_have_text("第 2 / 3 手")
            await page.locator('[data-action="analyze"][data-reveal="false"]').click()
            await expect(page.locator(".intent")).to_be_visible()
            await expect(page.locator(".candidate")).to_have_count(0)
            await page.locator('[data-action="analyze"][data-reveal="true"]').click()
            await expect(page.locator(".candidate").first).to_be_visible()
            assert "B9" in await page.locator(".candidate").first.inner_text()
            await no_overflow("desktop board")
            await page.screenshot(path=str(artifacts / "web-board.png"), full_page=True)
            checks.append("hidden and revealed teaching levels are separate")

            # Delay an earlier turn request. The more recent selected turn wins.
            started = asyncio.Event()
            async def slow_turn(route):
                response = await route.fetch()
                started.set()
                await asyncio.sleep(0.45)
                await route.fulfill(response=response)
            url = "**/api/v1/games/" + manual + "?turn=0"
            await page.route(url, slow_turn)
            await page.locator('[data-action="jump"][data-turn="0"]').first.click()
            await started.wait()
            await page.evaluate("const e=document.querySelector('#turn-slider');e.value='1';e.dispatchEvent(new Event('change',{bubbles:true}));")
            await expect(page.locator(".move-position")).to_have_text("第 1 / 3 手")
            await page.wait_for_timeout(600)
            await expect(page.locator(".move-position")).to_have_text("第 1 / 3 手")
            await page.unroute(url, slow_turn)
            checks.append("late turn response cannot overwrite the latest selection")

            # An actual failed API request must restore its original label.
            async def fail_analysis(route):
                await route.fulfill(status=503, json={"detail": "浏览器验收：模拟服务暂不可用"})
            await page.route("**/analysis", fail_analysis)
            await page.locator('[data-action="analyze"]').click()
            await expect(page.locator("#toast")).to_contain_text("模拟服务暂不可用")
            await expect(page.locator('[data-action="analyze"]')).to_have_text("给我一个思考方向")
            await expect(page.locator('[data-action="analyze"]')).to_be_enabled()
            await page.unroute("**/analysis", fail_analysis)
            checks.append("analysis failure restores enabled button and label")

            # Import a finished example through the SGF form.
            await navigate("games")
            await page.locator('[data-action="import-modal"]').click()
            sgf = "(;FF[4]GM[1]CA[UTF-8]SZ[9]KM[7.5]RU[Chinese]GN[" + prefix + " · 教学示例];B[cc];W[dc];B[cd];W[dd];B[bc];W[ec];B[ce];W[ed];B[bd];W[de];B[cf];W[ef];B[bf];W[df];B[bg];W[eg])"
            await page.locator("#sgf-text").fill(sgf)
            async with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/games/import")) as response:
                await page.get_by_role("button", name="导入并复盘", exact=True).click()
            imported = (await (await response.value).json())["id"]
            created.append(imported)
            await expect(page.locator("#board")).to_be_visible()
            assert len((await request("/games/" + imported))["moves"]) == 16
            checks.append("SGF example import retains 16 moves")

            # Delayed analysis from another board must not replace current UI.
            await navigate("board/" + manual, "#board")
            began = asyncio.Event()
            async def slow_analysis(route):
                response = await route.fetch()
                data = await response.json()
                data["summary"] = "旧棋局迟回内容，不应该出现在另一盘"
                began.set()
                await asyncio.sleep(0.5)
                await route.fulfill(status=200, json=data)
            await page.route("**/analysis", slow_analysis)
            await page.locator('[data-action="analyze"]').click()
            await began.wait()
            await page.evaluate("location.hash=" + json.dumps("board/" + imported))
            await expect(page.locator("h1")).to_contain_text("教学示例")
            await page.wait_for_timeout(650)
            assert "旧棋局迟回内容" not in await page.locator("#content").inner_text()
            await page.unroute("**/analysis", slow_analysis)
            checks.append("late analysis cannot cross board navigation")

            await page.locator('[data-action="review"]').click()
            await expect(page.locator('[data-action="review-start"][data-scope="full"]')).to_be_visible()
            async with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/review")) as response:
                await page.locator('[data-action="review-start"][data-scope="full"]').click()
            job = await (await response.value).json()
            assert job["scope"] == "full"
            await expect(page.locator(".key-move").first).to_be_visible(timeout=15000)
            reviewed = await request("/games/" + imported)
            assert reviewed["review"]["coverage"]["complete"]
            assert reviewed["review"]["coverage"]["analyzed"] == 8
            assert all(item["loss"] is None for item in reviewed["review"]["items"])
            await page.locator('.key-move [data-action="save-practice"]').first.click()
            await expect(page.locator("#toast")).to_contain_text("已加入错题本")
            checks.append("full background review covers every own move without fake scores")

            # UI cancellation fixture. Backend cancellation has separate API tests.
            cancel_job = {"id": "browser-fixture-job", "job_id": "browser-fixture-job", "game_id": imported, "status": "running", "scope": "full", "progress": 0, "total": 8}
            async def queued_review(route):
                await route.fulfill(status=202, json=cancel_job)
            async def job_poll(route):
                await route.fulfill(status=200, json=cancel_job)
            async def cancel_review(route):
                cancel_job["status"] = "cancelled"
                await route.fulfill(status=200, json=cancel_job)
            await page.route("**/review", queued_review)
            await page.route("**/jobs/browser-fixture-job", job_poll)
            await page.route("**/jobs/browser-fixture-job/cancel", cancel_review)
            await page.locator('[data-action="review"]').click()
            await page.locator('[data-action="review-start"][data-scope="full"]').click()
            await expect(page.locator('[data-action="cancel-review"]')).to_be_visible()
            await page.locator('[data-action="cancel-review"]').click()
            await expect(page.locator("#toast")).to_contain_text("复盘已停止")
            await page.unroute("**/review", queued_review)
            await page.unroute("**/jobs/browser-fixture-job", job_poll)
            await page.unroute("**/jobs/browser-fixture-job/cancel", cancel_review)
            checks.append("review cancellation UI fixture restores report controls")

            async with page.expect_download() as info:
                await page.locator('[data-action="export-sgf"]').click()
            exported = await info.value
            assert exported.suggested_filename.endswith(".sgf")
            assert "GM[1]" in Path(await exported.path()).read_text(encoding="utf-8")
            checks.append("SGF export produces a real downloadable file")

            await navigate("practice")
            await expect(page.locator('.game-row [data-action="practice-game"]').first).to_be_visible()
            await page.locator('.game-row [data-action="practice-game"]').first.click()
            await expect(page.locator("#board")).to_be_visible()
            async with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/fork")) as response:
                await page.locator('[data-action="fork"]').click()
            fork = (await (await response.value).json())["id"]
            created.append(fork)
            await expect(page.locator("h1")).to_contain_text("试下")
            before = len((await request("/games/" + fork))["moves"])
            await play(8, 8)
            assert len((await request("/games/" + fork))["moves"]) == before + 1
            assert len((await request("/games/" + imported))["moves"]) == 16
            await page.locator('[data-action="finish-modal"]').click()
            await page.locator("#result").select_option("B+R")
            await page.locator("#mood").select_option("happy")
            await page.locator("#reflection").fill("我先数气，再落子。")
            async with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/finish")):
                await page.get_by_role("button", name="保存，结束这盘棋", exact=True).click()
            assert (await request("/games/" + fork))["status"] == "finished"
            checks.append("saved mistake opens an independent playable fork")

            await navigate("practice")
            await page.locator('[data-action="puzzle"][data-id="capture-one"]').click()
            await point("#puzzle-board", 0, 0)
            await expect(page.locator(".result-try")).to_be_visible()
            await point("#puzzle-board", 4, 5)
            await expect(page.locator(".result-good")).to_be_visible()
            await page.locator('#modal [data-action="close-modal"]').click()
            checks.append("puzzle gives wrong-answer guidance and verifies the correct answer")

            await navigate("growth")
            await expect(page.locator(".metrics")).to_be_visible()
            await no_overflow("desktop growth")
            await navigate("home")
            await no_overflow("desktop home")
            await page.screenshot(path=str(artifacts / "web-home.png"), full_page=True)
            await page.set_viewport_size({"width": 390, "height": 844})
            await no_overflow("mobile home")
            await page.screenshot(path=str(artifacts / "web-mobile.png"), full_page=True)
            for route in ("games", "board/" + imported, "practice", "growth", "settings"):
                await navigate(route, "#board" if route.startswith("board/") else "h1")
                await no_overflow("mobile " + route.split("/")[0])
            async with page.expect_download() as info:
                await page.locator('[data-action="export-data"]').click()
            family = await info.value
            backup = json.loads(Path(await family.path()).read_text(encoding="utf-8"))
            assert backup["format"] == "go-coaching-family-export"
            checks.append("family data export is valid JSON")
            assert not errors, errors
            completed = True
        except Exception as exc:
            errors.append(str(exc))
            raise
        finally:
            # The screenshots above are captured before deleting test games.
            for game_id in reversed(created):
                response = await context.request.delete(args.url + "/api/v1/games/" + game_id)
                if response.status not in (200, 404):
                    errors.append("Could not delete synthetic game " + game_id)
            if created:
                checks.append("only synthetic games created by this run were deleted")
            report = {"status": "passed" if completed and not errors else "failed", "checks": checks, "page_errors": errors, "console_errors": console_errors,
                      "note": "HTTP 503 console messages are expected for the deliberately failed engine/analysis checks. Cancellation UI uses a fixture; backend cancellation has separate tests. No real KataGo was run."}
            (artifacts / "browser-results.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            await browser.close()
        print(json.dumps(report, ensure_ascii=False, indent=2))
        assert not errors, errors
        return True


async def main(args):
    """Optionally create an isolated database/server for the duration of tests."""
    if not args.start_server:
        return await run(args)
    root = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory(prefix="go-coach-browser-") as folder:
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        env = dict(os.environ)
        env["GOCOACH_DB"] = str(Path(folder) / "browser.sqlite3")
        env["GOCOACH_ENV"] = "development"
        env["PYTHONPATH"] = str(root / "backend")
        for key in ("KATAGO_BIN", "KATAGO_MODEL", "KATAGO_CONFIG"):
            env.pop(key, None)
        args.url = f"http://127.0.0.1:{port}"
        with (Path(folder) / "server.log").open("w", encoding="utf-8") as log:
            server = subprocess.Popen([sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port)],
                                      cwd=root, env=env, stdout=log, stderr=log)
            try:
                deadline = time.monotonic() + 12
                while True:
                    if server.poll() is not None:
                        raise RuntimeError("Temporary backend did not start; check installed backend dependencies.")
                    try:
                        reader, writer = await asyncio.open_connection("127.0.0.1", port)
                        writer.close()
                        await writer.wait_closed()
                        break
                    except OSError:
                        if time.monotonic() > deadline:
                            raise RuntimeError("Temporary backend startup timed out.")
                        await asyncio.sleep(0.1)
                return await run(args)
            finally:
                server.terminate()
                try:
                    server.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait(timeout=3)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://127.0.0.1:8766")
    parser.add_argument("--browser", default=None, help="Optional Chromium path; omit to use the browser installed by Playwright.")
    parser.add_argument("--artifacts", default="test-results/browser")
    parser.add_argument("--start-server", action="store_true", help="Start and clean up a temporary local backend and database.")
    sys.exit(0 if asyncio.run(main(parser.parse_args())) else 2)
