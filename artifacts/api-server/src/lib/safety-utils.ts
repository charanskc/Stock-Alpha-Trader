/**
 * safety-utils.ts — pure, side-effect-free safety functions
 *
 * Extracted here so they can be unit-tested without Zerodha/DB dependencies.
 */

export interface QuoteLike {
  last_price: number;
  ohlc: { open: number; high: number; low: number };
}

/** Intraday momentum signals from today's OHLC */
export function calcMomentum(q: QuoteLike) {
  const range = q.ohlc.high - q.ohlc.low;
  const priceInRange = range > 0 ? ((q.last_price - q.ohlc.low) / range) * 100 : 50;
  const fromOpen = q.ohlc.open > 0 ? ((q.last_price - q.ohlc.open) / q.ohlc.open) * 100 : 0;
  return {
    priceInRange: Math.round(priceInRange),
    fromOpenPct: parseFloat(fromOpen.toFixed(2)),
  };
}

/**
 * Validate a quote map.
 * Returns null if OK, or an error string describing the problem.
 */
export function validateQuotes(
  quotes: Record<string, { last_price: number }>,
  symbols: string[],
): string | null {
  const found = symbols.filter((s) => quotes[s]);
  if (found.length === 0) return "No quotes returned for any symbol";

  const zeroPrices = found.filter((s) => !quotes[s].last_price || quotes[s].last_price === 0);
  if (zeroPrices.length > found.length * 0.5)
    return `More than 50% of quotes have zero prices (${zeroPrices.length}/${found.length}): ${zeroPrices.join(", ")}`;

  const nanPrices = found.filter((s) => isNaN(quotes[s].last_price));
  if (nanPrices.length > 0) return `NaN prices detected for: ${nanPrices.join(", ")}`;

  return null;
}

/**
 * Returns true if every price in `quotes` matches `lastPrices` exactly.
 * Two consecutive identical snapshots = stale API feed.
 */
export function isStaleData(
  quotes: Record<string, { last_price: number }>,
  lastPrices: Record<string, number>,
): boolean {
  const symbols = Object.keys(quotes);
  if (symbols.length === 0 || Object.keys(lastPrices).length === 0) return false;
  const matchCount = symbols.filter((s) => quotes[s]?.last_price === lastPrices[s]).length;
  return matchCount === symbols.length;
}

/**
 * Deterministic quantity calculation — Claude never provides this.
 * Returns 0 if the stock price exceeds the available budget per position.
 */
export function calcQuantity(capital: number, maxPositionPct: number, price: number): number {
  if (price <= 0) return 0;
  const budget = (capital * maxPositionPct) / 100;
  return Math.max(0, Math.floor(budget / price));
}

/**
 * Returns the maximum loss (in ₹) that can be incurred on a single position,
 * given the stop-loss % and position size constraint.
 */
export function calcMaxLossPerTrade(
  capital: number,
  maxPositionPct: number,
  stopLossPct: number,
): number {
  const positionValue = (capital * maxPositionPct) / 100;
  return parseFloat(((positionValue * stopLossPct) / 100).toFixed(2));
}

/**
 * Returns true if the current IST time is at or after 15:00,
 * meaning no new BUY entries should be opened.
 * Accepts an optional Date for testability.
 */
export function isNearMarketClose(utcNow?: Date): boolean {
  const now = utcNow ?? new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const totalMinutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return totalMinutes >= 15 * 60; // 15:00 IST
}

/**
 * NSE tick size by price band.
 * < ₹10  → ₹0.01
 * ₹10–₹99.99 → ₹0.05
 * ≥ ₹100 → ₹0.10  (most large-caps including INFY, TCS, RELIANCE etc.)
 */
export function getNSETickSize(price: number): number {
  if (price >= 100) return 0.10;
  if (price >= 10) return 0.05;
  return 0.01;
}

/**
 * Compute a limit order price with a small slippage buffer to improve fill probability.
 * BUY: limit slightly above ask to fill immediately.
 * SELL: limit slightly below bid.
 * Result is rounded to the correct NSE tick size for the stock's price band.
 */
export function calcLimitPrice(
  price: number,
  side: "BUY" | "SELL",
  bufferPct = 0.2,
): number {
  const buffer = (price * bufferPct) / 100;
  const raw = side === "BUY" ? price + buffer : price - buffer;
  const tick = getNSETickSize(price);
  // Round to nearest valid tick, then fix floating-point noise
  return parseFloat((Math.round(raw / tick) * tick).toFixed(2));
}

/**
 * Returns true if a SELL order on `symbol` would be a short-sell
 * (i.e., we don't currently hold any quantity of that symbol).
 */
export function isShortSell(
  symbol: string,
  action: "BUY" | "SELL",
  openPositions: Array<{ tradingsymbol: string; quantity: number }>,
): boolean {
  if (action !== "SELL") return false;
  const pos = openPositions.find((p) => p.tradingsymbol === symbol);
  return !pos || pos.quantity <= 0;
}

/**
 * Total P&L from the trade ledger: realized P&L of closed trades plus
 * unrealized P&L of open positions. Account value is not used because it
 * also contains funds the bot never traded, so it is not a P&L baseline.
 * The percentage is relative to allocated capital, when one is set.
 */
export function calcTotalPnl(
  realizedPnl: number,
  unrealizedPnl: number,
  allocatedCapital: number,
): { totalPnl: number; totalPnlPercent: number } {
  const totalPnl = realizedPnl + unrealizedPnl;
  const totalPnlPercent = allocatedCapital > 0 ? (totalPnl / allocatedCapital) * 100 : 0;
  return { totalPnl, totalPnlPercent };
}
