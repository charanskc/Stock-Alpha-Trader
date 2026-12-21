import math
from datetime import datetime, time, timezone

from .broker import IST


def market_open(now, holidays):
    local = now.astimezone(IST)
    return (local.weekday() < 5 and local.date().isoformat() not in holidays
            and time(9, 15) <= local.time().replace(tzinfo=None) < time(15, 30))


def position_size(capital, risk_fraction, price, stop, position_limit, available):
    values = (capital, risk_fraction, price, stop, position_limit, available)
    if any(not math.isfinite(value) for value in values) or not 0 < stop < price:
        raise ValueError("Invalid position sizing inputs")
    return max(0, math.floor(min(capital * risk_fraction / (price - stop),
                                 position_limit / price, available / price)))


def validate_signal(signal, config, now):
    age = (now - signal.created_at).total_seconds()
    if age < -5 or age > config.signal_validity_seconds:
        raise ValueError("Expired or future-dated signal")
    if signal.confidence < config.min_confidence:
        raise ValueError("Confidence below configured minimum")
    if not market_open(now, config.holidays):
        raise ValueError("Exchange closed or configured holiday")
    if signal.action == "BUY" and now.astimezone(IST).time().replace(tzinfo=None) >= time(15, 0):
        raise ValueError("No new entries after 15:00 IST")


def daily_start(now):
    return now.astimezone(IST).replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc).isoformat()