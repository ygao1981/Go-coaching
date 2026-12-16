# Windows 接好真实 KataGo 引擎

核对日期：2026-12-16。

本项目可以直接运行在 Windows 上，不需要 WSL、虚拟机或 Docker。实时教练的数气、提子、连接等可核实事实由本地规则程序生成；需要比较候选着法和全局变化时，必须接好真实 KataGo。配置向导会调用项目的真实局面检查，只有引擎返回有效候选才会报告通过。

## 最少步骤

1. 安装 Python 3.12 或更新版本。在项目目录运行 `python -m pip install -r backend/requirements.txt`。如果你的 Python 使用 Windows 启动器，可将命令中的 `python` 换成 `py -3`。
2. 准备完整解压的 KataGo 文件夹和一个模型 `.bin.gz` 文件。已有这些文件时可以直接使用。也可以将它们放入项目的 `tools/katago/`，向导会列出找到的文件，不会扫描整台电脑。
3. 双击项目根目录的 `setup-katago-windows.cmd`。按提示输入编号、拖入文件或粘贴路径，先选择 `katago.exe`，再选择模型。引擎文件夹里的 DLL 和子目录应一起保留。
4. 等待“真实引擎验证通过”。然后运行 `start-windows.cmd`，或 `python scripts/run.py`。在本机浏览器打开 `http://127.0.0.1:8000`，由家长完成设置，在教学棋盘启用引擎辅助讲解。

**若还没有引擎**：在第 3 步输入 `D`。向导会显示官方固定版本的下载地址和 SHA-256，再询问一次。只有输入 `下载` 或 `yes` 后才下载约 5.9 MB 的 Windows x64 CPU AVX2 包。下载完成后先核验大小与 SHA-256，再检查 ZIP 路径后解压。不会覆盖已存在的版本目录。

**若还没有模型**：到 [KataGo 官方模型列表](https://katagotraining.org/networks/) 下载一项 **Network File**，保留 `.bin.gz` 格式；不要选择 Raw Checkpoint。向导不自动下载模型。先按下一节选择，再把本机模型路径交给向导。

向导不会安装 Python 或显卡驱动，也不会替你判断电脑是否支持 AVX2。如果 CPU 版无法启动，请看“故障处理”。

## 选择引擎和模型

### 引擎

截至核对日期，官方最新版是 v1.18.2，但它只发布了 CUDA 后端的更新。官方明确说明，其他后端继续使用 v1.18.1。本项目的可选自动下载固定为 **v1.18.1 Eigen AVX2 Windows x64**，不会跟随未核对的新版本更新。

| 本机条件 | 可选官方版本 | 配置方式与取舍 |
| --- | --- | --- |
| Windows x64，CPU 支持 AVX2 | Eigen AVX2 v1.18.1 | 向导的 `D` 选项。不要求独立显卡，适合先验证完整流程；速度需本机测量。 |
| Windows x64，旧 CPU 不支持 AVX2 | Eigen v1.18.1 | 从官方发布页手动下载不含 `avx2` 的包，完整解压后选择其中的 exe。 |
| 已有可用 OpenCL 驱动的显卡 | OpenCL v1.18.1 | 完整解压后选择 exe；首次启动可能进行设备调优。 |
| 希望使用 Windows DirectX 12 图形设备 | ONNX DirectML v1.18.1 | 选择带 `directml` 的官方包；路径没有 `directml` 字样时必须加 `--backend directml`，生成 `onnxProvider = directml`。仍需兼容设备和驱动。 |
| Intel GPU，已准备匹配驱动 | ONNX OpenVINO v1.18.1 | 使用 `--backend openvino`；向导默认设备为 GPU。NPU 设置不在此向导范围内。 |
| 已配置相匹配 CUDA、cuDNN 的 NVIDIA 电脑 | CUDA v1.18.2 | 手动选择匹配运行库的官方版本。首次接入通常比 CPU 版多一些运行库配置。 |

后端会改变硬件要求、首次加载耗时和搜索速度。不要只按文件名中的版本号选择。向导可以选择本机已有引擎；其官方下载功能只提供上表的 CPU AVX2 包。

官方固定 CPU 下载：

```text
https://github.com/lightvector/KataGo/releases/download/v1.18.1/katago-v1.18.1-eigenavx2-windows-x64.zip
大小：5899607 字节
SHA-256：0d62ffa41ee04dd89dd1b80fe45e306c837231cb1e2dccb4f5780d0ca7c313db
```

旧 CPU 对应的非 AVX2 包，手动下载后也可在 PowerShell 用 `Get-FileHash -Algorithm SHA256 "下载的文件路径"` 核对：

```text
https://github.com/lightvector/KataGo/releases/download/v1.18.1/katago-v1.18.1-eigen-windows-x64.zip
大小：5903072 字节
SHA-256：074485cf150c38aa3bb14ac9f54f2952ffefbceb44673709bbb8a83650bf95d6
```

以上大小和 SHA-256 来自 [官方 v1.18.1 发布 API](https://api.github.com/repos/lightvector/KataGo/releases/tags/v1.18.1) 的 asset 元数据，而非第三方镜像。

### 模型

推荐先使用官方 README 提到的通用模型：

```text
kata1-b18c384nbt-s9996604416-d4316597426.bin.gz
```

在 [官方模型列表](https://katagotraining.org/networks/) 查找这个名称，下载对应的 Network File。它是 2024-05-26 上传的通用模型，**不是当前最新模型**。本次未取得该固定文件的官方 SHA-256，因此向导不会自动下载或宣称已验证它的文件哈希；实际运行检查会验证引擎能否加载你选择的模型并返回有效分析。

如果 CPU 上的响应时间不适合练习，可先降低向导的搜索次数，例如 `--visits 100`，再用真实局面检查测量。仍然过慢时，可以从官方 README 链接的 [旧模型归档](https://katagoarchive.org/g170/neuralnets/index.html) 选择较小的模型，例如约 11 MB 的：

```text
g170e-b10c128-s1141046784-d204142634.bin.gz
```

较小旧模型更易运行，但分析质量与现代较大模型有差距。不要把文件名、搜索次数、某个网络评级或本次检查结果当作“业余五段认证”。硬件、模型、搜索预算、局面复杂度都会影响结果；本项目也不保证孩子获得某个段位。

## 不用交互窗口的配置命令

先关闭已运行的弈伴服务。在项目根目录运行：

```bat
py -3 scripts\setup_katago.py --binary "C:\Tools\KataGo\katago.exe" --model "C:\Tools\KataGo\kata1-b18c384nbt-s9996604416-d4316597426.bin.gz"
```

使用 DirectML 或首次调优较慢的显卡时，可显式指定后端和预热：

```bat
py -3 scripts\setup_katago.py --binary "C:\Tools\KataGo-DirectML\katago.exe" --model "C:\Tools\KataGo\model.bin.gz" --backend directml --warmup --timeout 90
```

`--warmup` 会先单独运行 KataGo `benchmark`，最多等待 300 秒，再运行真实局面检查。不是每次启动都要预热。`--timeout` 是项目等待一次分析的上限，允许 0.1—120 秒；它不是承诺每手会在这个时间内完成。向导的版本检查另有 20 秒上限。

可以用 `--threads 4` 调整每个分析任务的搜索线程，用 `--visits 100` 调整初始搜索次数。默认线程数为本机逻辑核心数与 4 的较小值，默认搜索次数为 100。先以能可靠返回结果的配置开始，再根据本机测量调整。

只想先保存路径时可加 `--skip-check`。此时仍检查 exe 的版本，但明确显示“尚不能称引擎已接通”。之后运行：

```bat
py -3 scripts\check_engine.py
```

独立版本检查和预热命令也可以手动执行：

```bat
"C:\Tools\KataGo\katago.exe" version
"C:\Tools\KataGo\katago.exe" benchmark -model "C:\Tools\KataGo\model.bin.gz" -config "C:\Projects\Go-coaching\tools\katago\go-coach-analysis.cfg"
```

路径仅为示例，应替换为你的实际文件。不要把文件移动后仍沿用旧 `.env` 路径。

## 向导改了什么

向导生成 `tools/katago/go-coach-analysis.cfg`。该配置与本项目的一个常驻、串行分析进程配合，固定分析输出为黑方视角，减少并发分析带来的不必要资源占用；界面及教练再结合孩子固定执棋颜色解释。

向导仅更新 `.env` 中以下五个键，保留其他已有配置、注释和家庭访问密钥：

```text
KATAGO_BIN
KATAGO_MODEL
KATAGO_CONFIG
KATAGO_VISITS
KATAGO_TIMEOUT
```

已有 `.env` 会先备份为 `.env.backup-时间戳`；已有分析配置也会备份。备份包含原家庭密钥，应保存在本机。项目的 `.gitignore` 已排除 `.env`、这些备份、引擎和模型目录。向导不删除棋谱、不重设家长授权，也不更改服务的默认本机监听地址。

如果操作系统中已有同名 `KATAGO_*` 环境变量，它们在正常启动时会优先于 `.env`。向导会提示冲突的键名，不输出变量值。请在启动服务之前更新或移除冲突变量。真实检查使用这次选定的路径，因此冲突提示不能忽略。

## 怎样判断确实接通

向导依次执行版本检查、保存配置、运行 `scripts/check_engine.py`。最后一步用一个真实的 9 路局面调用模型，并要求返回经过本地合法性校验的候选。只有该程序以成功状态退出，向导才显示“真实引擎验证通过”。

检查会输出实际耗时、引擎状态、`verified`、候选坐标和必要警告。若输出 `verified: false`，或者程序返回错误，即使本地教学还能正常数气，也没有完成真实引擎接入。修正问题后可再次运行检查。

本仓库的自动测试验证了配置保留、下载校验、安全解压、进程参数和成功/失败状态处理。开发环境没有实际运行 Windows 的 KataGo 二进制或你的模型，不能代替这一步本机检查。

## 故障处理

| 现象 | 处理 |
| --- | --- |
| `py` 或 `python` 不存在，或版本低于 3.12 | 安装合适版本的 Python，再重新打开终端。双击向导优先使用 `py -3`，没有 `py` 才用 `python`。 |
| exe 无法运行、立即退出或 CPU 指令集错误 | 确认使用 Windows x64 包。旧 CPU 尝试非 AVX2 Eigen 包；不要只复制 exe，保持完整解压目录。 |
| 提示缺少 DLL、CUDA、cuDNN 或设备 | 安装该官方后端要求的运行库/驱动，或者先选择无需独立显卡的 Eigen CPU 版验证流程。 |
| 下载失败或 SHA-256 不一致 | 向导不会运行该下载。可从上方官方发布页手动下载相同文件并核对哈希，再选本机 exe。不要改脚本跳过校验。 |
| 模型加载失败 | 确认文件是 Network File `.bin.gz`，不是 Raw Checkpoint、网页、未完成下载或 ONNX 文件。到官方列表重新取得模型。 |
| 第一次分析超时 | 先用 `--warmup` 或独立 `benchmark` 完成模型加载和设备调优，再运行 `scripts/check_engine.py`。后续仍超时，可减少搜索次数或选择更小的模型。 |
| DirectML/OpenVINO 程序能运行但分析失败 | 明确加 `--backend directml` 或 `--backend openvino` 重新生成对应配置，并检查设备/驱动。 |
| 配置成功，但网页仍显示未连接 | 停止并重新启动服务；核对向导提示的系统环境变量冲突；再次执行真实局面检查。 |
| 真实检查报告缺少 Python 模块 | 使用启动服务的同一个 Python 安装 `backend/requirements.txt`；虚拟环境用户应先激活对应环境，再用 `python scripts/setup_katago.py`。 |

不需要先购买新硬件。先完成本机真实检查和几手练习，再根据测得的等待时间决定是否调整模型或使用显卡后端。

## 官方来源

- KataGo 主仓库、运行方式与模型说明：<https://github.com/lightvector/KataGo>
- v1.18.1 发布说明：<https://github.com/lightvector/KataGo/releases/tag/v1.18.1>
- v1.18.1 发布资产元数据：<https://api.github.com/repos/lightvector/KataGo/releases/tags/v1.18.1>
- v1.18.2 CUDA 更新及其他后端仍用 v1.18.1 的说明：<https://github.com/lightvector/KataGo/releases/tag/v1.18.2>
- 官方分析配置示例：<https://github.com/lightvector/KataGo/blob/v1.18.1/cpp/configs/analysis_example.cfg>
- 官方模型列表：<https://katagotraining.org/networks/>
- 官方旧模型归档：<https://katagoarchive.org/g170/neuralnets/index.html>
- 模型许可：<https://katagotraining.org/network_license/>

上述版本、下载资产与模型列表按核对日期记录。向导固定下载已核对的 CPU 版本；本机文件选择可用于你自行核实的新版本。
