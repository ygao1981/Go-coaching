# 上游项目与资料

本仓库的应用代码围绕本项目需求编写。以下项目提供运行依赖、协议定义或产品设计参考。按所安装的具体版本保留和遵守上游许可证。

| 项目 | 本仓库中的使用 |
| --- | --- |
| [FastAPI](https://github.com/fastapi/fastapi) | Python HTTP API 运行依赖，通过 requirements 安装 |
| [Uvicorn](https://github.com/Kludex/uvicorn) | ASGI 服务运行依赖，通过 requirements 安装 |
| [Pydantic](https://github.com/pydantic/pydantic) | 请求数据校验，通过 requirements 安装 |
| [HTTPX](https://github.com/encode/httpx) | 测试客户端依赖 |
| [KataGo](https://github.com/lightvector/KataGo) | 可选独立分析进程；仓库只实现协议适配，不捆绑引擎或模型 |
| [KaTrain](https://github.com/sanderland/katrain) | 复盘、重试和分层反馈的产品思路参考，未复制其客户端源码 |
| [Sabaki](https://github.com/SabakiHQ/Sabaki) | 棋谱编辑与变化管理的交互参考，未复制其客户端源码 |
| [SGF FF4](https://www.red-bean.com/sgf/sgf4.html) | 棋谱格式与坐标规范 |
| [微信官方 API 类型说明](https://github.com/wechat-miniprogram/api-typings) | 核对小程序接口含义 |

内置 8 道题与演示 SGF 为本项目编写的简单教学内容，没有从商业题库复制。棋谱由用户主动导入，用户应确认其使用权限。

KataGo 模型、二进制与其中依赖各自有分发条件。后续若把它们打包发布，应核对对应下载版本的 LICENSE / notices，而不是仅保留此说明。
