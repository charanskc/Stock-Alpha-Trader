import { describe, test, expect } from "vitest";
import {
  calcQuantity,
  calcMaxLossPerTrade,
  calcLimitPrice,
  isNearMarketClose,
  isShortSell,
  validateQuotes,
  isStaleData,
  calcMomentum,
  calcTotalPnl,
} from "../lib/safety-utils";

describe("calcTotalPnl — from the trade ledger, not account value", () => {
  test("no trades means zero P&L, regardless of allocation or account size", () => {
    expect(calcTotalPnl(0, 0, 10000)).toEqual({ totalPnl: 0, totalPnlPercent: 0 });
  });
  test("sums realized and unrealized P&L against allocated capital", () => {
    expect(calcTotalPnl(800, 200, 10000)).toEqual({ totalPnl: 1000, totalPnlPercent: 10 });
    expect(calcTotalPnl(-300, -200, 10000)).toEqual({ totalPnl: -500, totalPnlPercent: -5 });
  });
  test("no allocation reports the amount without a percentage", () => {
    expect(calcTotalPnl(500, 0, 0)).toEqual({ totalPnl: 500, totalPnlPercent: 0 });
  });
});

// ─── calcQuantity ─────────────────────────────────────────────────────────────
describe("calcQuantity — deterministic, never uses Claude's value", () => {
  test("floor division: ₹1000 capital, 20% budget, ₹100 stock → 2 shares", () => {
    expect(calcQuantity(1000, 20, 100)).toBe(2);
  });
  test("floors partial shares: ₹1000 * 20% / ₹150 = 1.33 → 1", () => {
    expect(calcQuantity(1000, 20, 150)).toBe(1);
  });
  test("returns 0 when price exceeds full position budget", () => {
    expect(calcQuantity(1000, 20, 201)).toBe(0); // budget ₹200, price ₹201
  });
  test("returns 0 for zero price (guard against division by zero)", () => {
    expect(calcQuantity(1000, 20, 0)).toBe(0);
  });
  test("returns 0 for negative price", () => {
    expect(calcQuantity(1000, 20, -1)).toBe(0);
  });
  test("handles small capital correctly", () => {
    expect(calcQuantity(500, 20, 100)).toBe(1); // ₹100 budget, ₹100 stock
  });
});

// ─── calcMaxLossPerTrade ──────────────────────────────────────────────────────
describe("calcMaxLossPerTrade — derived ceiling, no extra field needed", () => {
  test("₹1000 capital, 20% position, 2% stop-loss → ₹4 max loss", () => {
    expect(calcMaxLossPerTrade(1000, 20, 2)).toBe(4);
  });
  test("₹10000 capital, 20% position, 3% stop-loss → ₹60 max loss", () => {
    expect(calcMaxLossPerTrade(10000, 20, 3)).toBe(60);
  });
});

// ─── isNearMarketClose ────────────────────────────────────────────────────────
describe("isNearMarketClose — blocks new BUY entries after 15:00 IST", () => {
  // IST = UTC + 5:30, so 15:00 IST = 09:30 UTC
  const makeUTC = (utcH: number, utcM: number) =>
    new Date(Date.UTC(2025, 0, 6, utcH, utcM, 0)); // Monday

  test("returns false at 14:59 IST (09:29 UTC)", () => {
    expect(isNearMarketClose(makeUTC(9, 29))).toBe(false);
  });
  test("returns true at exactly 15:00 IST (09:30 UTC)", () => {
    expect(isNearMarketClose(makeUTC(9, 30))).toBe(true);
  });
  test("returns true at 15:01 IST (09:31 UTC)", () => {
    expect(isNearMarketClose(makeUTC(9, 31))).toBe(true);
  });
  test("returns true at 15:25 IST (09:55 UTC) — well past cutoff", () => {
    expect(isNearMarketClose(makeUTC(9, 55))).toBe(true);
  });
  test("returns false at 09:15 IST (03:45 UTC) — early morning", () => {
    expect(isNearMarketClose(makeUTC(3, 45))).toBe(false);
  });
});

// ─── isShortSell ──────────────────────────────────────────────────────────────
describe("isShortSell — blocks naked sell orders", () => {
  const positions = [
    { tradingsymbol: "TCS", quantity: 5 },
    { tradingsymbol: "INFY", quantity: 3 },
  ];

  test("not a short sell when selling a stock we hold", () => {
    expect(isShortSell("TCS", "SELL", positions)).toBe(false);
  });
  test("short sell detected when selling a stock not in holdings", () => {
    expect(isShortSell("RELIANCE", "SELL", positions)).toBe(true);
  });
  test("BUY actions are never flagged as short sells", () => {
    expect(isShortSell("RELIANCE", "BUY", positions)).toBe(false);
  });
  test("short sell when position exists but quantity is 0", () => {
    const zeroPos = [{ tradingsymbol: "TCS", quantity: 0 }];
    expect(isShortSell("TCS", "SELL", zeroPos)).toBe(true);
  });
  test("not a short sell against empty positions for BUY", () => {
    expect(isShortSell("TCS", "BUY", [])).toBe(false);
  });
});

// ─── calcLimitPrice ───────────────────────────────────────────────────────────
describe("calcLimitPrice — LIMIT orders with 0.2% price buffer", () => {
  test("BUY limit is above market price", () => {
    const limit = calcLimitPrice(1000, "BUY", 0.2);
    expect(limit).toBeGreaterThan(1000);
  });
  test("SELL limit is below market price", () => {
    const limit = calcLimitPrice(1000, "SELL", 0.2);
    expect(limit).toBeLessThan(1000);
  });
  test("result is rounded to nearest ₹0.05 (NSE tick size)", () => {
    const limit = calcLimitPrice(1000, "BUY", 0.2);
    expect(limit * 20).toBeCloseTo(Math.round(limit * 20), 5);
  });
  test("BUY buffer is ~0.2% above price", () => {
    const limit = calcLimitPrice(500, "BUY", 0.2);
    expect(limit).toBeGreaterThan(500);
    expect(limit).toBeLessThan(502); // buffer is 1 rupee on ₹500 stock
  });
});

// ─── validateQuotes ───────────────────────────────────────────────────────────
describe("validateQuotes — kill switch on bad API data", () => {
  test("returns null for valid quotes", () => {
    const quotes = {
      "NSE:TCS": { last_price: 3500 },
      "NSE:INFY": { last_price: 1700 },
    };
    expect(validateQuotes(quotes, ["NSE:TCS", "NSE:INFY"])).toBeNull();
  });

  test("error when no symbols returned", () => {
    expect(validateQuotes({}, ["NSE:TCS", "NSE:INFY"])).toMatch(/No quotes/);
  });

  test("error when >50% of prices are zero", () => {
    const quotes = {
      "NSE:TCS": { last_price: 0 },
      "NSE:INFY": { last_price: 0 },
      "NSE:RELIANCE": { last_price: 2500 },
    };
    expect(validateQuotes(quotes, ["NSE:TCS", "NSE:INFY", "NSE:RELIANCE"])).toMatch(/zero prices/);
  });

  test("error when any price is NaN", () => {
    const quotes = {
      "NSE:TCS": { last_price: NaN },
      "NSE:INFY": { last_price: 1700 },
    };
    expect(validateQuotes(quotes, ["NSE:TCS", "NSE:INFY"])).toMatch(/NaN/);
  });

  test("ok when minority of prices are zero", () => {
    const quotes: Record<string, { last_price: number }> = {};
    for (let i = 0; i < 10; i++) quotes[`NSE:STOCK${i}`] = { last_price: i === 0 ? 0 : 1000 };
    expect(validateQuotes(quotes, Object.keys(quotes))).toBeNull(); // 1/10 = 10% zeros, ok
  });
});

// ─── isStaleData ──────────────────────────────────────────────────────────────
describe("isStaleData — detects frozen API feed", () => {
  const quotes = { "NSE:TCS": { last_price: 3500 }, "NSE:INFY": { last_price: 1700 } };

  test("stale when all prices match last snapshot", () => {
    const last = { "NSE:TCS": 3500, "NSE:INFY": 1700 };
    expect(isStaleData(quotes, last)).toBe(true);
  });

  test("not stale when any price changed", () => {
    const last = { "NSE:TCS": 3510, "NSE:INFY": 1700 };
    expect(isStaleData(quotes, last)).toBe(false);
  });

  test("not stale on first scan (empty lastPrices)", () => {
    expect(isStaleData(quotes, {})).toBe(false);
  });
});

// ─── calcMomentum ─────────────────────────────────────────────────────────────
describe("calcMomentum — intraday technical signals", () => {
  test("priceInRange=100 when at day high", () => {
    const q = { last_price: 100, ohlc: { open: 90, high: 100, low: 80 } };
    expect(calcMomentum(q).priceInRange).toBe(100);
  });
  test("priceInRange=0 when at day low", () => {
    const q = { last_price: 80, ohlc: { open: 90, high: 100, low: 80 } };
    expect(calcMomentum(q).priceInRange).toBe(0);
  });
  test("priceInRange=50 when midpoint of day range", () => {
    const q = { last_price: 90, ohlc: { open: 90, high: 100, low: 80 } };
    expect(calcMomentum(q).priceInRange).toBe(50);
  });
  test("fromOpenPct positive when price above open", () => {
    const q = { last_price: 105, ohlc: { open: 100, high: 110, low: 95 } };
    expect(calcMomentum(q).fromOpenPct).toBeGreaterThan(0);
  });
  test("fromOpenPct negative when price below open", () => {
    const q = { last_price: 95, ohlc: { open: 100, high: 110, low: 90 } };
    expect(calcMomentum(q).fromOpenPct).toBeLessThan(0);
  });
  test("handles flat range (high=low) without crashing", () => {
    const q = { last_price: 100, ohlc: { open: 100, high: 100, low: 100 } };
    expect(() => calcMomentum(q)).not.toThrow();
    expect(calcMomentum(q).priceInRange).toBe(50); // fallback
  });
});
