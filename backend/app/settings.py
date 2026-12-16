"""Small, explicit deployment configuration. No credentials are shipped."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    db_path: str
    token: str
    production: bool
    cors_origins: tuple[str, ...]
    max_body_bytes: int = 524288
    analysis_limit: int = 60

    def __post_init__(self) -> None:
        if self.production and len(self.token.strip()) < 32:
            raise RuntimeError("公网运行必须设置至少 32 位的 GOCOACH_TOKEN 家庭访问密钥。")
        if any(origin.strip() == "*" for origin in self.cors_origins):
            raise RuntimeError("请设置明确的网页域名，不能使用 * 跨域。")
        if self.max_body_bytes < 1 or self.analysis_limit < 1:
            raise ValueError("请求大小与分析频率上限必须大于零。")

    @classmethod
    def from_env(cls) -> "Settings":
        production = os.getenv("GOCOACH_ENV", "development").strip().lower() == "production"
        token = os.getenv("GOCOACH_TOKEN", "").strip()
        origins = tuple(x.strip() for x in os.getenv("GOCOACH_CORS_ORIGINS", "").split(",") if x.strip())
        return cls(
            db_path=os.getenv("GOCOACH_DB", str(Path(__file__).resolve().parents[2] / "data" / "go-coach.sqlite3")),
            token=token,
            production=production,
            cors_origins=origins,
        )
