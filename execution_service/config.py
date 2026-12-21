import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Config:
    mode: str = "paper"
    token: str = ""
    database: str = "data/execution.sqlite3"
    capital: float = 100000
    risk_per_trade: float = 0.01
    max_trades_per_day: int = 10
    daily_max_loss: float = 2000
    max_position_value: float = 20000
    max_portfolio_exposure: float = 60000
    min_confidence: float = 0.7
    signal_validity_seconds: int = 120
    quote_validity_seconds: int = 30
    cooldown_seconds: int = 300
    news_validity_hours: float = 24
    api_key: str = ""
    api_secret: str = ""
    access_token: str = ""
    holidays: tuple[str, ...] = ()

    @classmethod
    def from_env(cls, require_broker_secrets=True, require_api_token=True):
        config = cls(
            mode=os.getenv("TRADING_MODE", "paper"),
            token=os.getenv("EXECUTION_API_TOKEN", ""),
            database=os.getenv("EXECUTION_DATABASE", "data/execution.sqlite3"),
            capital=float(os.getenv("ACCOUNT_CAPITAL", os.getenv("PAPER_CAPITAL", "100000"))),
            risk_per_trade=float(os.getenv("RISK_PER_TRADE", "0.01")),
            max_trades_per_day=int(os.getenv("MAX_TRADES_PER_DAY", "10")),
            daily_max_loss=float(os.getenv("DAILY_MAX_LOSS", "2000")),
            max_position_value=float(os.getenv("MAX_POSITION_VALUE", "20000")),
            max_portfolio_exposure=float(os.getenv("MAX_PORTFOLIO_EXPOSURE", "60000")),
            min_confidence=float(os.getenv("MIN_CONFIDENCE", "0.7")),
            signal_validity_seconds=int(os.getenv("SIGNAL_VALIDITY_SECONDS", "120")),
            quote_validity_seconds=int(os.getenv("QUOTE_VALIDITY_SECONDS", "30")),
            cooldown_seconds=int(os.getenv("TRADE_COOLDOWN_SECONDS", "300")),
            news_validity_hours=float(os.getenv("NEWS_VALIDITY_HOURS", "24")),
            api_key=os.getenv("ZERODHA_API_KEY", ""),
            api_secret=os.getenv("ZERODHA_API_SECRET", ""),
            access_token=os.getenv("ZERODHA_ACCESS_TOKEN", ""),
            holidays=tuple(filter(None, os.getenv("MARKET_HOLIDAYS", "").split(","))),
        )
        config.validate(require_broker_secrets, require_api_token)
        return config

    def validate(self, require_broker_secrets=True, require_api_token=True):
        import math

        if self.mode not in ("paper", "live"):
            raise ValueError("TRADING_MODE must be paper or live")
        if require_api_token and len(self.token) < 32:
            raise ValueError("EXECUTION_API_TOKEN must contain at least 32 characters")
        if require_broker_secrets and self.mode == "live" and not (self.api_key and self.api_secret and self.holidays):
            raise ValueError("Live mode requires Zerodha credentials and MARKET_HOLIDAYS")
        for value in (self.capital, self.daily_max_loss, self.max_position_value,
                      self.max_portfolio_exposure, self.news_validity_hours):
            if not math.isfinite(value) or value <= 0:
                raise ValueError("Risk budgets must be finite and positive")
        if not 0 < self.risk_per_trade <= 0.02 or not 0 <= self.min_confidence <= 1:
            raise ValueError("Invalid risk fraction or confidence")
        if min(self.max_trades_per_day, self.signal_validity_seconds,
               self.quote_validity_seconds, self.cooldown_seconds) <= 0:
            raise ValueError("Limits and expiry values must be positive")


def load_environment(path=".env"):
    from dotenv import load_dotenv

    load_dotenv(Path(path), override=False)