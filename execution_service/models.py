import json
import math
import re
from dataclasses import asdict, dataclass
from datetime import datetime, timezone


@dataclass(frozen=True)
class TradeSignal:
    trade_id: str
    symbol: str
    action: str
    confidence: float
    qty: int
    stop_loss: float
    target: float
    timestamp: str
    reasoning: str
    reference_price: float
    order_type: str = "LIMIT"
    stop_mode: str = "fixed"
    atr: float = 0

    def __post_init__(self):
        if any(not isinstance(value, str) for value in (self.trade_id, self.symbol, self.action, self.timestamp, self.reasoning)):
            raise ValueError("Signal identifiers, timestamp and reasoning must be strings")
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", self.trade_id):
            raise ValueError("Invalid trade_id")
        if not re.fullmatch(r"[A-Z0-9&-]{1,30}", self.symbol):
            raise ValueError("Invalid NSE symbol")
        if self.action not in ("BUY", "SELL") or self.order_type not in ("LIMIT", "MARKET"):
            raise ValueError("Invalid action or order type")
        if type(self.qty) is not int or self.qty < 1:
            raise ValueError("qty must be a positive integer")
        values = (self.confidence, self.stop_loss, self.target, self.reference_price, self.atr)
        if any(type(value) not in (int, float) or not math.isfinite(value) for value in values):
            raise ValueError("Signal contains non-finite numbers")
        if not 0 <= self.confidence <= 1 or self.reference_price <= 0 or self.atr < 0:
            raise ValueError("Invalid confidence, price or ATR")
        if self.action == "BUY" and not 0 < self.stop_loss < self.reference_price < self.target:
            raise ValueError("BUY requires stop_loss < reference_price < target")
        if self.stop_mode not in ("fixed", "atr", "trailing"):
            raise ValueError("Invalid stop mode")
        if self.stop_mode == "atr" and self.atr <= 0:
            raise ValueError("ATR stop requires positive ATR")
        if not isinstance(self.reasoning, str) or not 1 <= len(self.reasoning) <= 4000:
            raise ValueError("reasoning is required (max 4000 characters)")
        self.created_at

    @property
    def created_at(self):
        timestamp = datetime.fromisoformat(self.timestamp.replace("Z", "+00:00"))
        if timestamp.tzinfo is None:
            raise ValueError("timestamp must include timezone")
        return timestamp.astimezone(timezone.utc)

    def payload(self):
        return json.dumps(asdict(self), sort_keys=True, allow_nan=False)