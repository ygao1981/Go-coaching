"""Real-browser 2.0 smoke checks using synthetic data on a local test server.

Use --start-server for an isolated temporary database. A missing browser returns
blocked/exit 2. This script never claims that an actual speaker or cloud speech
recognition worked merely because a browser API accepted a request.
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
        raise SystemExit("Use a dedicated localhost test service; synthetic records will be written.")
    artifacts = Path(args.artifacts).resolve()
    artifacts.mkdir(parents=True, exist_ok=True)
    checks, errors, console_errors, created, created_training = [], [], [], [], []
    completed = False
    token = os.environ.get("GOCOACH_TOKEN", "")
    prefix = "语音辅导验收-" + uuid4().hex[:6]
    async with async_playwright() as pw:
        try:
            browser = await pw.chromium.launch(executable_path=args.browser, headless=True, args=["--no-sandbox"])
        except (PlaywrightError, OSError) as exc:
            report = {"status":"blocked", "checks":[], "page_errors":[],
                      "reason":"Real browser could not start. No browser, visual, or audible checks were performed.",
                      "diagnostic":str(exc)[:1800]}
            (artifacts / "browser-results.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            print(json.dumps(report, ensure_ascii=False, indent=2))
            return False
        context = await browser.new_context(viewport={"width":1365,"height":1000}, accept_downloads=True)
        if token:
            await context.add_init_script("localStorage.setItem('go-coach-token', " + json.dumps(token) + ");")
            await context.set_extra_http_headers({"Authorization":"Bearer " + token})
        page = await context.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
        page.on("dialog", lambda d: d.accept())

        async def request(path, method="GET", data=None):
            response = await context.request.fetch(args.url + "/api/v1" + path, method=method, data=data)
            assert response.ok, (path,response.status,await response.text())
            return await response.json()

        async def navigate(route, ready="h1"):
            await page.goto(args.url + "/#" + route)
            await expect(page.locator(ready)).to_be_visible()

        def endpoint(name, method="POST"):
            return lambda r: r.request.method == method and r.url.endswith(name)

        async def point(x,y,canvas_id="#board",size=9):
            canvas = page.locator(canvas_id)
            await expect(canvas).to_have_attribute("data-size",str(size))
            pad = float(await canvas.get_attribute("data-pad"))
            cell = float(await canvas.get_attribute("data-cell"))
            await canvas.click(position={"x":pad+x*cell,"y":pad+y*cell})

        async def play(x,y):
            await point(x,y)
            async with page.expect_response(endpoint("/coach")) as coaching:
                async with page.expect_response(endpoint("/moves")):
                    await page.get_by_role("button",name="确认落子",exact=True).click()
            result = await (await coaching.value).json()
            await expect(page.locator("#modal")).not_to_be_visible()
            await expect(page.locator(".live-headline")).to_be_visible()
            return result

        async def no_overflow(label):
            assert not await page.evaluate("document.documentElement.scrollWidth > window.innerWidth + 1"), label
            checks.append("layout:" + label)

        try:
            health = await request("/health")
            assert not health["engine"]["configured"], "Use a test environment without a real engine."
            await navigate("settings", 'form[data-form="profile"]')
            await page.locator("#nickname").fill("小棋手")
            await page.locator('input[name="guardian_consent"]').check()
            async with page.expect_response(endpoint("/profile","PUT")):
                await page.get_by_role("button",name="保存家庭设置",exact=True).click()
            checks.append("guardian consent saved through the UI")

            await navigate("home")
            await page.locator('[data-action="live-modal"]').first.click()
            await page.locator("#live-title").fill(prefix)
            await page.locator("#live-color").select_option("W")
            await page.locator("#live-size").select_option("9")
            async with page.expect_response(endpoint("/games")) as response:
                await page.locator('[data-action="live-start-text"]').click()
            game_id = (await (await response.value).json())["id"]
            created.append(game_id)
            await expect(page.locator("#board")).to_be_visible()
            await expect(page.locator(".voice-panel")).to_be_visible()
            first = await play(2,2)
            assert first["child_color"] == "W" and first["event"] == "opponent_move"
            assert not first["candidates"]
            await expect(page.locator(".hint-list")).to_have_count(0)
            checks.append("opponent black move automatically requests fixed-white-child question, with hints hidden")

            async with page.expect_response(endpoint("/coach")) as response:
                await page.locator('[data-action="coach"][data-stage="hint"]').click()
            assert (await (await response.value).json())["stage"] == "hint"
            await expect(page.locator(".hint-list")).to_be_visible()
            async with page.expect_response(endpoint("/coach")) as response:
                await page.locator('[data-action="coach"][data-stage="options"]').click()
            options = await (await response.value).json()
            assert options["candidate_source"] == "local"
            assert options["candidates"] and all(c["move"]["color"] == "W" for c in options["candidates"])
            checks.append("progressive hints and legal local options have an explicit source")
            second = await play(6,6)
            assert second["event"] == "child_move" and not second["candidates"]
            checks.append("child white move gets feedback without presenting black replies as child's options")

            await page.locator("#coordinate-input").fill("D4")
            await page.locator('form[data-form="coordinate"] button[type="submit"]').click()
            assert len((await request("/games/" + game_id))["moves"]) == 2
            await expect(page.locator("#modal")).to_contain_text("黑棋 D4")
            async with page.expect_response(endpoint("/moves")):
                await page.get_by_role("button",name="确认落子",exact=True).click()
            assert len((await request("/games/" + game_id))["moves"]) == 3
            async with page.expect_response(endpoint("/undo")):
                await page.locator('[data-action="undo"]').click()
            assert len((await request("/games/" + game_id))["moves"]) == 2
            checks.append("typed coordinate is previewed before save, and undo restores the previous position")
            await no_overflow("desktop live board")
            await page.screenshot(path=str(artifacts / "web-live.png"),full_page=True)

            # A late response from the previous board cannot appear after navigation.
            began = asyncio.Event()
            async def slow_coach(route):
                response = await route.fetch()
                data = await response.json()
                data["summary"] = "过期局面的讲解不得显示"
                began.set()
                await asyncio.sleep(.45)
                await route.fulfill(status=200,json=data)
            await page.route("**/coach",slow_coach)
            await page.locator('[data-action="coach"][data-stage="question"]').click()
            await asyncio.wait_for(began.wait(),5)
            await page.locator('a.nav-item[href="#games"]').click()
            await expect(page.locator("h1")).to_be_visible()
            await page.wait_for_timeout(600)
            assert "过期局面的讲解不得显示" not in await page.locator("#content").inner_text()
            await page.unroute("**/coach",slow_coach)
            checks.append("old coach reply is discarded after navigation")

            await page.locator('[data-action="import-modal"]').click()
            await page.locator("#sgf-text").fill("(;GM[1]FF[4]CA[UTF-8]SZ[9]KM[7.5]RU[Chinese]GN[语音版保留复盘];B[cc];W[gg];B[cd];W[gf])")
            async with page.expect_response(endpoint("/games/import")) as response:
                await page.get_by_role("button",name="导入并复盘",exact=True).click()
            imported = (await (await response.value).json())["id"]
            created.append(imported)
            await expect(page.locator("#board")).to_be_visible()
            await page.locator('[data-action="review"]').click()
            await page.locator('[data-action="review-start"][data-scope="full"]').click()
            await expect(page.locator(".key-move").first).to_be_visible(timeout=15000)
            report = (await request("/games/" + imported))["review"]
            assert report["coverage"]["complete"] and report["coverage"]["analyzed"] == 2
            async with page.expect_download() as download:
                await page.locator('[data-action="export-sgf"]').click()
            assert (await download.value).suggested_filename.endswith(".sgf")
            checks.append("SGF import, complete review and export remain functional")

            await navigate("training")
            await expect(page.locator("#training-topic")).to_be_visible()
            await page.locator("#training-topic").select_option("semeai")
            await page.locator("#training-level").select_option("1")
            async with page.expect_response(endpoint("/training/sessions"),timeout=90000) as response:
                await page.locator('[data-action="training-generate"]').first.click()
            exercise = await (await response.value).json()
            created_training.append(exercise["id"])
            await expect(page.locator("#training-board")).to_be_visible()
            attempted = None
            for square in exercise["allowed_points"]:
                async with page.expect_response(endpoint("/attempt"),timeout=90000) as response:
                    await point(square["x"],square["y"],"#training-board",exercise["size"])
                actual = await response.value
                if actual.status == 200:
                    attempted = await actual.json()
                    break
                assert actual.status == 400
                await page.wait_for_timeout(100)
            assert attempted and attempted["revision"] == 1
            assert attempted["status"] in ("active","success","failed","unresolved")
            async with page.expect_response(endpoint("/reset")) as response:
                await page.locator('[data-action="training-reset"]').click()
            reset = await (await response.value).json()
            assert reset["problem_key"] == exercise["problem_key"] and reset["board"] == exercise["board"]
            checks.append("generated training accepts a legal child move, responds, and resets the same problem")
            await no_overflow("desktop training")
            await page.screenshot(path=str(artifacts / "web-training.png"),full_page=True)
            await page.set_viewport_size({"width":390,"height":844})
            for route in ("home","board/"+game_id,"training","games","practice","growth","settings"):
                await navigate(route,"#board" if route.startswith("board/") else "h1")
                await no_overflow("mobile " + route.split("/")[0])
            await page.screenshot(path=str(artifacts / "web-mobile.png"),full_page=True)
            assert not errors, errors
            completed = True
        except Exception as exc:
            errors.append(str(exc))
        finally:
            for session_id in created_training:
                await context.request.delete(args.url + "/api/v1/training/sessions/" + session_id)
            for game_id in reversed(created):
                response = await context.request.delete(args.url + "/api/v1/games/" + game_id)
                if response.status not in (200,404):
                    errors.append("Could not remove a synthetic test game")
            report = {"status":"passed" if completed and not errors else "failed","checks":checks,
                      "page_errors":errors,"console_errors":console_errors,
                      "note":"Actual speaker output, cloud recognition, Windows and a real KataGo model are not validated by this script."}
            (artifacts / "browser-results.json").write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding="utf-8")
            await browser.close()
        print(json.dumps(report,ensure_ascii=False,indent=2))
        if not completed or errors:
            raise AssertionError("Browser checks failed; see browser-results.json")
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
