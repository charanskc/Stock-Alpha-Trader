import hashlib
import random
import time
from datetime import datetime, timedelta, timezone

import httpx


IST = timezone(timedelta(hours=5, minutes=30))


class BrokerError(Exception):
    def __init__(self, message, kind="network", ambiguous=False):
        super().__init__(message)
        self.kind = kind
        self.ambiguous = ambiguous


class KiteBroker:
    def __init__(self, config, client=None, sleep=time.sleep):
        self.config = config
        self.token = config.access_token
        self.client = client or httpx.Client(timeout=httpx.Timeout(10, connect=5))
        self.sleep = sleep
        self.failures = 0
        self.open_until = 0.0
        self.api_errors = 0
        self.user = None

    def close(self):
        self.client.close()

    def request(self, method, path, data=None, params=None, authenticated=True):
        if time.monotonic() < self.open_until:
            raise BrokerError("Broker circuit open", "circuit")
        if authenticated and not self.token:
            raise BrokerError("Zerodha authentication required", "authentication")
        headers = {"X-Kite-Version": "3"}
        if authenticated:
            headers["Authorization"] = f"token {self.config.api_key}:{self.token}"
        attempts = 3 if method == "GET" else 1
        for attempt in range(attempts):
            try:
                response = self.client.request(method, "https://api.kite.trade" + path,
                                               headers=headers, data=data, params=params)
                if response.status_code in (401, 403):
                    self.token = ""
                    raise BrokerError("Zerodha token expired or invalid", "authentication")
                if response.status_code == 429 or response.status_code >= 500:
                    raise BrokerError("Broker rate limited or unavailable", "unavailable", method != "GET")
                payload = response.json()
                if not response.is_success or payload.get("status") != "success":
                    raise BrokerError(str(payload.get("message", "Broker rejected request"))[:300],
                                      "rejected", False)
                self.failures = 0
                return payload["data"]
            except (httpx.HTTPError, ValueError, KeyError) as error:
                failure = BrokerError("Broker transport or malformed response", "network", method != "GET")
                failure.__cause__ = error
            except BrokerError as error:
                failure = error
            self.api_errors += 1
            if failure.kind in ("authentication", "rejected"):
                raise failure
            self.failures += 1
            if self.failures >= 3:
                self.open_until = time.monotonic() + 30
            if attempt + 1 == attempts:
                raise failure
            self.sleep(min(4, 0.5 * 2 ** attempt) + random.uniform(0, 0.2))

    def session(self):
        if self.token and self.user is None:
            self.user = self.request("GET", "/user/profile")
        return {"isConnected": bool(self.token), "apiConfigured": bool(self.config.api_key and self.config.api_secret),
                "userId": (self.user or {}).get("user_id"), "userName": (self.user or {}).get("user_name"),
                "expiresAt": None, "mode": "live"}

    def login_url(self):
        from urllib.parse import urlencode

        return "https://kite.zerodha.com/connect/login?" + urlencode({"api_key": self.config.api_key, "v": 3})

    def connect(self, request_token):
        checksum = hashlib.sha256((self.config.api_key + request_token + self.config.api_secret).encode()).hexdigest()
        result = self.request("POST", "/session/token", authenticated=False,
                              data={"api_key": self.config.api_key, "request_token": request_token, "checksum": checksum})
        self.token = result["access_token"]
        self.user = result
        return self.session()

    def quotes(self, symbols):
        return self.request("GET", "/quote", params=[("i", symbol) for symbol in symbols])

    def orders(self):
        return self.request("GET", "/orders")

    def positions(self):
        return self.request("GET", "/portfolio/positions")

    def holdings(self):
        return self.request("GET", "/portfolio/holdings")

    def funds(self):
        return self.request("GET", "/user/margins/equity")

    def place(self, signal, qty, tag, price):
        result = self.request("POST", "/orders/regular", data={
            "tradingsymbol": signal.symbol, "exchange": "NSE", "transaction_type": signal.action,
            "quantity": qty, "order_type": signal.order_type, "product": "MIS", "validity": "DAY",
            "tag": tag, **({"price": price} if signal.order_type == "LIMIT" else {}),
        })
        if not result.get("order_id"):
            raise BrokerError("Missing broker order ID", ambiguous=True)
        return str(result["order_id"])

    def modify(self, order_id, price):
        return self.request("PUT", f"/orders/regular/{order_id}", data={"price": price})

    def cancel(self, order_id):
        return self.request("DELETE", f"/orders/regular/{order_id}")