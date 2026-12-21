import hashlib


def detect_patterns(candles, symbol="UNKNOWN"):
    rows = list(candles)
    if not rows:
        return []
    current = rows[-1]
    opening, close, high, low = (float(current[key]) for key in ("open", "close", "high", "low"))
    span = high - low
    if span <= 0:
        return []
    body = abs(close - opening)
    lower, upper = min(opening, close)-low, high-max(opening, close)
    candidates = []

    def add(name, direction, confidence):
        identifier = hashlib.sha256(f"{symbol}:{current['timestamp']}:{name}".encode()).hexdigest()
        candidates.append({"pattern": name, "action": direction, "confidence": round(min(0.99, confidence), 4), "signal_id": identifier})

    if body / span <= 0.1:
        add("Doji", "HOLD", 1 - body/span)
    downtrend = len(rows) >= 4 and rows[-2]["close"] < rows[-4]["close"]
    if downtrend and 0.05 <= body/span <= 0.35 and lower >= 2*body and upper <= body:
        add("Hammer", "BUY", 0.6 + 0.3*lower/span)
    if len(rows) >= 2:
        previous = rows[-2]
        previous_open, previous_close = previous["open"], previous["close"]
        if close > opening and previous_close < previous_open and opening <= previous_close and close >= previous_open:
            add("Bullish Engulfing", "BUY", 0.65 + 0.25*body/span)
        if close < opening and previous_close > previous_open and opening >= previous_close and close <= previous_open:
            add("Bearish Engulfing", "SELL", 0.65 + 0.25*body/span)
    if len(rows) >= 3:
        first, middle = rows[-3], rows[-2]
        first_body = abs(first["close"] - first["open"])
        middle_body = abs(middle["close"] - middle["open"])
        if first_body > 0 and middle_body <= first_body * 0.3:
            midpoint = (first["open"] + first["close"]) / 2
            if first["close"] < first["open"] and close > opening and close > midpoint and min(middle["open"], middle["close"]) <= first["close"]:
                add("Morning Star", "BUY", 0.8)
            if first["close"] > first["open"] and close < opening and close < midpoint and max(middle["open"], middle["close"]) >= first["close"]:
                add("Evening Star", "SELL", 0.8)
    return sorted(candidates, key=lambda pattern: pattern["confidence"], reverse=True)