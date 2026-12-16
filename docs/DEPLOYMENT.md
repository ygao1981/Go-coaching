# 部署与接入

核对日期：2026-12-16。下面给出可执行配置；尚未在用户电脑、VPS 或微信真机上部署。

## 1. 推荐先后顺序

先在 Windows 电脑启动网页，确认逐手录入与中文朗读；再接真实 KataGo 做全局候选分析。现有小程序可继续用于棋谱和复盘，本轮实时语音与生成对杀优先在电脑网页使用。

本项目默认是 **一个家庭共享同一份数据**。家庭密钥持有人可以访问全部棋谱。它没有面向公众运营的独立账号、付费、教室管理或多家庭隔离机制。若改成对外服务，应先实现独立用户身份和数据隔离。

## 2. Windows 原生运行

安装 Python 3.12，无需 WSL、Docker 或 PostgreSQL。双击 `start-windows.cmd` 即可创建环境并启动。浏览器访问 `http://127.0.0.1:8000`。

手动方式：

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
Copy-Item .env.example .env
.\.venv\Scripts\python.exe scripts\run.py
```

运行脚本从项目根目录读取 `.env`，不会执行其中的命令。已经设置的系统环境变量优先。

第一次进入“设置”，填写昵称，勾选家长确认。此后可创建棋局、导入示例 SGF 和练习。服务默认仅监听本机回环地址。

首页直接开始实时辅导，选孩子执棋颜色，点击开启语音并试听。中文朗读使用浏览器提供的声音，不依赖本项目的云端语音 Key。语音输入须另行主动启用，由浏览器提示麦克风权限；不能用它是否可用判断朗读是否可用。

2.0 增加 `training_sessions` 表，启动时自动创建，旧棋谱保留。升级前建议运行备份脚本。新增接口和版本校验见 [V2_CONTRACT.md](V2_CONTRACT.md)。

升级依赖时手动重新执行 `pip install -r backend/requirements.txt`。双击脚本中的安装标记只避免每次启动都联网，不会替你自动升级依赖。

### 接入真实 KataGo

Windows 用户优先双击 `setup-katago-windows.cmd`，可选择已有程序与模型、写入配置、预热和执行真实引擎检查。向导说明和经核对的官方CPU下载项见 [KATAGO_WINDOWS.md](KATAGO_WINDOWS.md)。下面保留手动配置方式。

#### 下载内容

从 [KataGo 官方 Releases](https://github.com/lightvector/KataGo/releases) 下载与操作系统和硬件匹配的二进制。从 [官方训练网站](https://katagotraining.org/networks/) 下载兼容网络文件。不要假设一个版本号下每种硬件后端都有新文件；按实际发布资产选择。

- 有合适 GPU：按官方说明选择 OpenCL / CUDA / TensorRT 等后端。
- 没有 GPU：可考虑官方 Eigen CPU 版本。模型大小、搜索次数和 CPU 性能会直接影响延迟。
- 本仓库不包含引擎和模型，未替用户下载或安装。首次网络加载可能较慢。

以 Windows 为例，把程序和模型放入自己的目录，并修改 `.env`：

```dotenv
KATAGO_BIN=C:/Tools/KataGo/katago.exe
KATAGO_MODEL=C:/Tools/KataGo/model.bin.gz
KATAGO_CONFIG=C:/Projects/Go-coaching/deploy/katago-analysis.cfg
KATAGO_VISITS=400
KATAGO_TIMEOUT=45
```

以上路径是示例，必须改成实际路径。`KATAGO_MODEL` 可以按官方引擎支持的格式选文件。不要把示例文件名当成已经下载的模型。

仓库配置采用单局面并发、每局面 2 个搜索线程作为起点。弱 CPU 可以先将访问次数调到 100—200，实际测量每个局面的耗时；这不是已验证的硬件性能承诺。不要把 visits 直接换算成“三级”或“五段”棋力。

在项目根目录执行：

```powershell
.\.venv\Scripts\python.exe scripts\check_engine.py
```

检查输出：

| 字段 | 说明 |
| --- | --- |
| `verified: true` | 本次确实获得并验证了真实引擎结果 |
| `root` | 黑方视角的目差、胜率和访问数 |
| `candidates` | 通过本地规则合法性检查的候选坐标 |
| `elapsed_seconds` | 这台设备的本次耗时，不代表所有局面 |
| `warnings` | 如配置不兼容或超时，会说明降级原因 |

脚本退出码非 0 表示没有完成有效引擎分析。只有基础教学结果时不会假装通过。确认后重启主服务。

### 引擎适配细节

1. 使用官方 `analysis` JSON 行协议，不经过 shell 拼接命令。
2. 固定黑方评估视角。黑白双方失分按下棋方正确换算。
3. 按请求 ID、手数和搜索完成标志匹配返回，忽略迟到的其他结果。
4. 保留真实落子历史与初始摆子，拒绝非法候选。
5. 按引擎 `order` 排候选，不简单选择最大分值。
6. 超时后停止进程，下一次请求重新启动；不会把旧结果当成新棋局结果。

协议参照 [KataGo Analysis Engine](https://github.com/lightvector/KataGo/blob/master/docs/Analysis_Engine.md)。适配器按当前官方协议编写；具体二进制与模型组合仍要运行上面的实测脚本。

## 3. Linux / VPS

基础网页与存储不需要新装 MariaDB 或 PostgreSQL。SQLite 对此版本的单家庭规模足够简单；AI 分析是否适合 VPS 要看实际 CPU / GPU 与内存，不能仅凭 VPS 可以运行 Python 就判断速度足够。

```bash
git clone https://github.com/ygao1981/Go-coaching.git
cd Go-coaching
python3 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
cp .env.example .env
```

生成随机家庭密钥：

```bash
.venv/bin/python -c "import secrets; print(secrets.token_urlsafe(32))"
```

把输出存进服务器 `.env`，不要发到公开仓库或前端源码：

```dotenv
GOCOACH_ENV=production
GOCOACH_TOKEN=这里填刚才生成的随机密钥
GOCOACH_DB=data/go-coach.sqlite3
```

然后启动：

```bash
.venv/bin/python scripts/run.py
```

默认仅监听 `127.0.0.1:8000`。使用自己的反向代理公开 HTTPS。`deploy/Caddyfile` 提供最小示例，将 `go.example.com` 改为自己的域名，并完成 DNS 与证书条件。

### 常驻运行

`deploy/go-coach.service` 是 systemd 示例。先准备实际目录及低权限账号，再修改路径并启用：

```bash
sudo useradd --system --home /opt/go-coaching --shell /usr/sbin/nologin gocoach
sudo mkdir -p /opt/go-coaching/data /opt/go-coaching/logs
sudo chown -R gocoach:gocoach /opt/go-coaching
sudo cp deploy/go-coach.service /etc/systemd/system/go-coach.service
sudo systemctl daemon-reload
sudo systemctl enable --now go-coach
```

这些命令假设你已将仓库与虚拟环境放到 `/opt/go-coaching`。不要在已有其他用途的目录上直接照搬权限命令。KataGo 程序、模型和配置也必须是此账号可读/可执行的实际路径。OpenCL/CUDA 可能另需设备权限；按硬件后端要求调整。

**保持一个 Uvicorn worker。** 当前队列和引擎管理属于单服务进程。重启后未完成任务会显示失败，用户可以重新提交；已经保存的棋谱不会丢失。没有在这个版本中伪装成分布式任务系统。

### 可选 Docker 基础服务

设置好 `.env` 的强随机密钥后：

```bash
docker compose up -d --build
```

Compose 将 8000 端口绑定到宿主机 `127.0.0.1`，并用命名卷保存家庭数据。仍需反向代理提供 HTTPS。

这个镜像只包含基础教学服务，**不包含 KataGo 或 GPU 驱动**。需要引擎时优先按上面的原生安装方式部署。若自行扩展镜像，要确保二进制、系统库与 GPU 运行时匹配；不能简单把 Windows 的 `katago.exe` 挂载到 Linux 容器。

本次未执行 Docker 构建、systemd 启动或 VPS 部署，不将示例配置标为已上线。

## 4. 微信开发者工具与真机

### 开发者工具

导入 `miniprogram/`。项目原生运行，无 npm 构建步骤。使用自己的小程序 AppID。当前测试 AppID 不代表已创建、已认证或已发布小程序。

开发者工具访问本机服务时，可以暂时关闭合法域名 / TLS 校验。只用于本地调试。小程序“设置”里填 `http://127.0.0.1:8000` 及对应家庭密钥。

### 真机与正式版

微信正式网络要求与后台入口以 [官方网络文档](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html) 和当前公众平台后台为准。官方相关说明要求 HTTPS 与通信合法域名；域名备案等条件应按实际主体和部署地区核对。相关一手来源汇总在 [RESEARCH.md](RESEARCH.md)。

需要你实际准备：

- 自己的小程序 AppID 和能管理它的微信账号。
- 手机可访问的 HTTPS 后端域名及有效证书。
- 在小程序后台设置对应 request 合法域名。
- 按实际使用声明文件选择等涉及的隐私能力。代码处理同意与拒绝；后台声明由主体配置。
- 在“小程序设置”中输入家庭服务地址和密钥，再完成家长确认。

这个版本使用家庭密钥连接自有服务，没有把微信 AppSecret 放在小程序，也不需要把九九账号交给程序。

### 导入 SGF

已拿到 SGF 文件后，可以发送到微信“文件传输助手”，在小程序棋谱页选择聊天文件。也可以粘贴 SGF 文本。

微信 `wx.chooseMessageFile` 是会话文件选择能力。它不代表可以访问九九客户端的私有文件。用户已确认九九电脑端可以导出 SGF，平板端不能；本次未在当前电脑客户端实测菜单路径，也还没有收到真实导出文件。

## 5. 真实使用的核对步骤

| 步骤 | 预期结果 |
| --- | --- |
| 打开网页 / 小程序设置 | 服务连通；无引擎时明确显示基础教学 |
| 未确认家长同意时新建 | 明确引导确认，不偷偷保存学习记录 |
| 导入 `examples/teaching-9x9.sgf` | 9 路、16 手，能前后回放 |
| 手动落子、提子、撤销 | 棋盘与手数同步，无非法重叠落子 |
| 选择独立练习记谱 | 活跃期间只有通用思考清单，帮助逐步撤掉提示 |
| 陪伴辅导开启自动问题 | 手动录入对手一步后显示思考问题，候选仍要主动展开 |
| 结束后分析 | 可以查看问题、局部依据与逐层提示 |
| 未接 KataGo | 不显示伪造胜率，不假装能自动下棋 |
| 配好 KataGo 并运行检查脚本 | `verified: true`，坐标与手数正确 |
| 完整复盘 | 后台进度递增，覆盖数等于己方全部着法 |
| 取消任务 | 状态为已取消；正在计算的一个局面可能要等到本次超时后释放资源 |
| 收藏、分支、练习 | 原棋谱不改变，新分支可独立落子 |
| 导出与删除测试数据 | 导出可读；删除后原记录不可再访问 |

## 6. 备份与恢复

网页 / 小程序可以导出全部家庭数据 JSON，用于查看和迁移。这个版本没有自动 JSON 合并导入入口，避免误覆盖。

服务器完整备份用 SQLite 在线备份接口，能包含 WAL 中的已提交内容：

```bash
.venv/bin/python scripts/backup.py
```

恢复时先停止服务，另行备份当前数据。将确认过的备份文件复制到新的数据库路径，在 `.env` 中把 `GOCOACH_DB` 指向该文件，再启动服务。不要覆盖正在使用的数据库，也不要只复制运行中的主文件而遗漏 WAL。

`.env`、数据库、备份、模型和真实棋谱默认不提交 Git。项目示例只有合成教学内容。

## 7. 常见问题

| 现象 | 处理 |
| --- | --- |
| 401 / 密钥不正确 | 核对客户端与服务器 `GOCOACH_TOKEN`；不要把密钥放进 URL |
| 403 / 家长确认 | 到设置阅读隐私说明并确认 |
| 409 / 棋谱已改变 | 刷新当前棋局，避免多页面同时录入 |
| 引擎路径已配置但未验证 | 运行 `scripts/check_engine.py`，不要把路径存在当成接通 |
| KataGo 超时 | 降低 visits，核对模型和硬件；不要盲目增加并发 |
| SGF 提示 3.75 贴目不支持 | 核对是否以“子”为单位；程序不静默改成 7.5 |
| SGF 中盘摆子 / 不支持规则 | 保留原谱；当前只分析受支持的合法主线，不把不明局面交给引擎 |
| 微信开发工具可用、手机不可用 | 手机的 127.0.0.1 不是电脑；核对 HTTPS、域名、证书和后台配置 |
| 练习题太简单 | 内置为基础题；用自己的关键局面创建错题，进阶题库需另行建设 |
| 孩子仍然连败 | 先看真实棋谱与老师反馈，不能据应用统计推定心理或能力原因 |
