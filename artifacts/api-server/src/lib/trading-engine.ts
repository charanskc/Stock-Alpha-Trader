import { anthropic } from "@workspace/integrations-anthropic-ai";
import { db, tradesTable, aiLogTable, tradingSessionsTable, capitalTable, riskSettingsTable } from "@workspace/db";
import { desc, eq, gte, and } from "drizzle-orm";
import { logger } from "./logger";
import { isMarketOpen } from "./market-utils";
import {
  getZerodhaSession,
  getQuotes,
  getPositions,
  placeOrder,
  NSE_WATCHLIST,
  type KiteQuote,
} from "./zerodha-client";

// ─── Engine State ─────────────────────────────────────────────────────────────

interface TradingEngineState {
  isRunning: boolean;
  sessionId: number | null;
  sessionStartedAt: Date | null;
  tradesCount: number;
  todayPnl: number;
  lastAction: string | null;
  nextScanIn: number | null;
  scanInterval: ReturnType<typeof setInterval> | null;
  // Kill-switch tracking
  consecutiveErrors: number;
  lastQuotePrices: Record<string, number>; // symbol → last known price
  staleScanCount: number;                  // how many times prices were identical
}

const MAX_CONSECUTIVE_ERRORS = 3;
const MAX_STALE_SCANS = 2; // stop if data is stale for 2 consecutive scans

const state: TradingEngineState = {
  isRunning: false,
  sessionId: null,
  sessionStartedAt: null,
  tradesCount: 0,
  todayPnl: 0,
  lastAction: null,
  nextScanIn: null,
  scanInterval: null,
  consecutiveErrors: 0,
  lastQuotePrices: {},
  staleScanCount: 0,
};

// ─── Idempotency: per-scan lock ───────────────────────────────────────────────
// Cleared at the start of every scan cycle. Prevents placing the same order
// twice if a bug causes a cycle to run twice, or if a restart overlaps.
let currentScanOrderedSymbols = new Set<string>();

// ─── Public API ───────────────────────────────────────────────────────────────

export function getEngineState() {
  return {
    isRunning: state.isRunning,
    sessionStartedAt: state.sessionStartedAt?.toISOString() ?? null,
    tradesCount: state.tradesCount,
    todayPnl: state.todayPnl,
    status: state.isRunning ? "running" : "idle",
    lastAction: state.lastAction,
    nextScanIn: state.nextScanIn,
  };
}

async function getRiskSettings() {
  const rows = await db.select().from(riskSettingsTable).limit(1);
  if (rows.length > 0) return rows[0];
  const [created] = await db.insert(riskSettingsTable).values({}).returning();
  return created;
}

async function logAiEvent(
  eventType: string,
  symbol: string | null,
  analysis: string,
  decision: string | null,
  confidence: number | null,
  outcome: string | null,
) {
  await db.insert(aiLogTable).values({
    eventType, symbol, analysis, decision,
    confidence: confidence !== null ? String(confidence) : null,
    outcome,
  });
}

// ─── Kill Switch ──────────────────────────────────────────────────────────────

async function triggerKillSwitch(reason: string) {
  const msg = `🛑 KILL SWITCH TRIGGERED: ${reason}. Engine stopping immediately to protect capital.`;
  logger.error(msg);
  await logAiEvent("kill_switch", null, msg, null, null, "triggered");
  await stopEngine(`Kill switch: ${reason}`);
}

// ─── Start / Stop ─────────────────────────────────────────────────────────────

export async function startEngine(capitalAmount?: number): Promise<void> {
  if (state.isRunning) throw new Error("Trading engine already running");

  const session = getZerodhaSession();
  if (!session.isConnected) throw new Error("Not connected to Zerodha");

  const capital = await db.select().from(capitalTable).limit(1);
  if (capital.length === 0) {
    const amount = capitalAmount ?? 10000;
    await db.insert(capitalTable).values({ initialAmount: String(amount), currentAmount: String(amount), currency: "INR" });
  } else if (capitalAmount) {
    await db.update(capitalTable).set({ initialAmount: String(capitalAmount), currentAmount: String(capitalAmount) })
      .where(eq(capitalTable.id, capital[0].id));
  }

  const [session_] = await db.insert(tradingSessionsTable).values({
    status: "running",
    startCapital: String(capitalAmount ?? capital[0]?.currentAmount ?? 10000),
    tradesCount: 0,
  }).returning();

  state.isRunning = true;
  state.sessionId = session_.id;
  state.sessionStartedAt = new Date();
  state.tradesCount = 0;
  state.todayPnl = 0;
  state.lastAction = "Session started";
  state.consecutiveErrors = 0;
  state.lastQuotePrices = {};
  state.staleScanCount = 0;
  currentScanOrderedSymbols = new Set();

  await logAiEvent("session_start", null,
    "AI trading session started. Idempotency protection, kill switch, and MIS reconciliation active.",
    null, null, null);

  await runScanCycle();

  const SCAN_INTERVAL_MS = 5 * 60 * 1000;
  state.scanInterval = setInterval(async () => {
    if (!isMarketOpen()) { await stopEngine("Market closed"); return; }
    await runScanCycle();
  }, SCAN_INTERVAL_MS);

  state.nextScanIn = SCAN_INTERVAL_MS / 1000;
  logger.info({ sessionId: session_.id }, "Trading engine started");
}

export async function stopEngine(reason = "User requested stop"): Promise<void> {
  if (!state.isRunning) return;

  if (state.scanInterval) { clearInterval(state.scanInterval); state.scanInterval = null; }

  if (state.sessionId) {
    await db.update(tradingSessionsTable).set({
      status: "stopped",
      endedAt: new Date(),
      totalPnl: String(state.todayPnl),
      tradesCount: state.tradesCount,
    }).where(eq(tradingSessionsTable.id, state.sessionId));
  }

  await logAiEvent("session_end", null,
    `Session ended. Reason: ${reason}. Trades: ${state.tradesCount}. P&L: ₹${state.todayPnl.toFixed(2)}`,
    null, null, null);

  state.isRunning = false;
  state.sessionId = null;
  state.lastAction = `Stopped: ${reason}`;
  state.nextScanIn = null;
  currentScanOrderedSymbols = new Set();
  logger.info("Trading engine stopped");
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function calcMomentum(q: KiteQuote) {
  const range = q.ohlc.high - q.ohlc.low;
  const priceInRange = range > 0 ? ((q.last_price - q.ohlc.low) / range) * 100 : 50;
  const fromOpen = q.ohlc.open > 0 ? ((q.last_price - q.ohlc.open) / q.ohlc.open) * 100 : 0;
  return { priceInRange: Math.round(priceInRange), fromOpenPct: parseFloat(fromOpen.toFixed(2)) };
}

/** Check DB for a recent order for the same symbol+action within the last scan window */
async function hasRecentDBOrder(symbol: string, action: string): Promise<boolean> {
  const since = new Date(Date.now() - 6 * 60 * 1000); // 6 minutes (slightly more than scan interval)
  const recent = await db.select().from(tradesTable)
    .where(and(
      eq(tradesTable.symbol, symbol),
      eq(tradesTable.action, action.toLowerCase()),
      gte(tradesTable.createdAt, since),
    )).limit(1);
  return recent.length > 0;
}

/** Validate quotes data: returns null if data looks valid, or an error string if suspicious */
function validateQuotes(quotes: Record<string, KiteQuote>, symbols: string[]): string | null {
  const found = symbols.filter((s) => quotes[s]);
  if (found.length === 0) return "No quotes returned for any symbol";

  const zeroPrices = found.filter((s) => !quotes[s].last_price || quotes[s].last_price === 0);
  if (zeroPrices.length > found.length * 0.5) {
    return `More than 50% of quotes have zero prices (${zeroPrices.length}/${found.length}): ${zeroPrices.join(", ")}`;
  }

  const nanPrices = found.filter((s) => isNaN(quotes[s].last_price));
  if (nanPrices.length > 0) return `NaN prices detected for: ${nanPrices.join(", ")}`;

  return null;
}

/** Detect stale quotes: returns true if all prices are identical to the previous scan */
function isStaleData(quotes: Record<string, KiteQuote>): boolean {
  const symbols = Object.keys(quotes);
  if (symbols.length === 0 || Object.keys(state.lastQuotePrices).length === 0) return false;
  const matchCount = symbols.filter((s) => quotes[s]?.last_price === state.lastQuotePrices[s]).length;
  return matchCount === symbols.length; // 100% identical → stale
}

// ─── Main Scan Cycle ──────────────────────────────────────────────────────────

async function runScanCycle() {
  if (!isMarketOpen()) return;

  // Clear per-scan idempotency lock
  currentScanOrderedSymbols = new Set();

  try {
    state.lastAction = "Scanning market...";
    logger.info("Running AI market scan cycle");

    // Load risk settings and capital
    const [riskSettings, capitalRows] = await Promise.all([
      getRiskSettings(),
      db.select().from(capitalTable).limit(1),
    ]);

    const capital = parseFloat(capitalRows[0]?.currentAmount ?? "10000");
    const stopLossPct      = parseFloat(riskSettings.stopLossPercent);
    const maxDailyLossPct  = parseFloat(riskSettings.maxDailyLossPercent);
    const maxPositionPct   = parseFloat(riskSettings.maxPositionPercent);
    const maxConcurrentPos = parseInt(riskSettings.maxConcurrentPositions);
    const minConfidence    = parseFloat(riskSettings.minConfidence);

    // ── Fetch positions (kill switch on bad shape) ─────────────────────────
    let allPositions: { tradingsymbol: string; quantity: number; average_price: number; last_price: number; pnl: number }[] = [];
    try {
      const pos = await getPositions();
      if (!pos || !Array.isArray(pos.net)) {
        throw new Error("Positions API returned unexpected shape (non-array net)");
      }
      allPositions = pos.net;
      state.todayPnl = allPositions.reduce((s, p) => s + p.pnl, 0);
    } catch (e) {
      state.consecutiveErrors++;
      const msg = `Positions API error (${state.consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}): ${String(e)}`;
      await logAiEvent("error", null, msg, null, null, null);
      logger.warn(msg);
      if (state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        await triggerKillSwitch(`${MAX_CONSECUTIVE_ERRORS} consecutive positions API failures`);
      }
      return;
    }

    const openPositions = allPositions.filter((p) => p.quantity > 0);

    // ── CIRCUIT BREAKER: Daily loss limit ──────────────────────────────────
    const maxDailyLoss = capital * maxDailyLossPct / 100;
    if (state.todayPnl <= -maxDailyLoss) {
      const msg = `🛑 CIRCUIT BREAKER: Day loss ₹${state.todayPnl.toFixed(2)} exceeded limit ₹${maxDailyLoss.toFixed(2)} (${maxDailyLossPct}% of ₹${capital}).`;
      await logAiEvent("circuit_breaker", null, msg, null, null, "triggered");
      await stopEngine(`Daily loss limit hit (₹${state.todayPnl.toFixed(2)})`);
      return;
    }

    // ── STOP-LOSS: Auto-exit losing positions ──────────────────────────────
    for (const pos of openPositions) {
      const entryValue = pos.average_price * pos.quantity;
      const pnlPct = entryValue > 0 ? (pos.pnl / entryValue) * 100 : 0;

      if (pnlPct < -stopLossPct) {
        const msg = `🔴 STOP-LOSS: ${pos.tradingsymbol} down ${pnlPct.toFixed(2)}% (limit: -${stopLossPct}%). Auto-selling ${pos.quantity} shares.`;
        await logAiEvent("stop_loss", pos.tradingsymbol, msg, `SELL ${pos.quantity} ${pos.tradingsymbol}`, null, null);
        logger.warn({ symbol: pos.tradingsymbol, pnlPct }, "Stop-loss triggered");

        // Idempotency: don't double-exit the same position
        const dedupeKey = `SELL:${pos.tradingsymbol}`;
        if (currentScanOrderedSymbols.has(dedupeKey)) {
          await logAiEvent("idempotency", pos.tradingsymbol,
            `Stop-loss SELL for ${pos.tradingsymbol} already placed this scan cycle — skipped duplicate.`, null, null, "skipped");
          continue;
        }
        const recentDB = await hasRecentDBOrder(pos.tradingsymbol, "sell");
        if (recentDB) {
          await logAiEvent("idempotency", pos.tradingsymbol,
            `Stop-loss SELL for ${pos.tradingsymbol} already exists in DB within last 6 minutes — skipped duplicate.`, null, null, "skipped");
          continue;
        }

        try {
          const orderId = await placeOrder({
            tradingsymbol: pos.tradingsymbol,
            exchange: "NSE",
            transaction_type: "SELL",
            quantity: pos.quantity,
            order_type: "MARKET",
            product: "MIS",
          });

          currentScanOrderedSymbols.add(dedupeKey);

          await db.insert(tradesTable).values({
            symbol: pos.tradingsymbol,
            tradingSymbol: pos.tradingsymbol,
            action: "sell",
            quantity: pos.quantity,
            price: String(pos.last_price),
            value: String(pos.last_price * pos.quantity),
            aiReasoning: `Auto stop-loss exit. Position was down ${pnlPct.toFixed(2)}%, exceeding ${stopLossPct}% stop-loss threshold.`,
            confidence: "1.00",
            status: "executed",
            orderId,
            pnl: String(pos.pnl),
            executedAt: new Date(),
          });

          state.tradesCount++;
          state.lastAction = `STOP-LOSS: Sold ${pos.quantity} ${pos.tradingsymbol}`;
          await logAiEvent("stop_loss", pos.tradingsymbol,
            `✅ Stop-loss exit complete: ${orderId}`, null, null, "executed");
        } catch (e) {
          // Stop-loss order FAILED — this is critical: position is now unprotected
          const criticalMsg = `🔴 CRITICAL: Stop-loss SELL for ${pos.tradingsymbol} FAILED: ${String(e)}. Position is UNPROTECTED. Triggering kill switch.`;
          await logAiEvent("kill_switch", pos.tradingsymbol, criticalMsg, null, null, "triggered");
          logger.error({ err: e, symbol: pos.tradingsymbol }, "Stop-loss execution FAILED — kill switch triggered");
          await triggerKillSwitch(`Stop-loss order failed for ${pos.tradingsymbol} — position unprotected`);
          return; // engine is now stopping
        }
      }
    }

    // ── Fetch quotes ───────────────────────────────────────────────────────
    const kiteSymbols = NSE_WATCHLIST.map((s) => `NSE:${s.symbol}`);
    let quotes: Record<string, KiteQuote> = {};
    try {
      quotes = await getQuotes(kiteSymbols);
    } catch (e) {
      state.consecutiveErrors++;
      const msg = `Quote fetch failed (${state.consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}): ${String(e)}`;
      await logAiEvent("error", null, msg, null, null, null);
      logger.warn(msg);
      if (state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        await triggerKillSwitch(`${MAX_CONSECUTIVE_ERRORS} consecutive quote API failures`);
      }
      return;
    }

    // ── Kill switch: validate quote data ──────────────────────────────────
    const quoteError = validateQuotes(quotes, kiteSymbols);
    if (quoteError) {
      state.consecutiveErrors++;
      const msg = `⚠ Quote validation failed (${state.consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}): ${quoteError}`;
      await logAiEvent("kill_switch", null, msg, null, null, state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS ? "triggered" : "warning");
      logger.warn(msg);
      if (state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        await triggerKillSwitch(`Quote data invalid after ${MAX_CONSECUTIVE_ERRORS} attempts: ${quoteError}`);
      }
      return;
    }

    // ── Kill switch: stale data detection ─────────────────────────────────
    if (isStaleData(quotes)) {
      state.staleScanCount++;
      const msg = `⚠ Stale market data detected (${state.staleScanCount}/${MAX_STALE_SCANS}): all prices identical to previous scan. API may be returning cached data.`;
      await logAiEvent("kill_switch", null, msg, null, null, state.staleScanCount >= MAX_STALE_SCANS ? "triggered" : "warning");
      logger.warn(msg);
      if (state.staleScanCount >= MAX_STALE_SCANS) {
        await triggerKillSwitch(`Market data stale for ${MAX_STALE_SCANS} consecutive scans — not safe to trade`);
        return;
      }
      return; // skip this cycle but don't stop yet
    } else {
      state.staleScanCount = 0; // reset if data looks fresh
    }

    // Prices are valid — reset error counter and snapshot for next stale check
    state.consecutiveErrors = 0;
    for (const sym of kiteSymbols) {
      if (quotes[sym]) state.lastQuotePrices[sym] = quotes[sym].last_price;
    }

    // ── Build market data for Claude ──────────────────────────────────────
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayTrades = await db.select().from(tradesTable)
      .where(gte(tradesTable.createdAt, today))
      .orderBy(desc(tradesTable.createdAt))
      .limit(20);

    const marketData = NSE_WATCHLIST.map((stock) => {
      const key = `NSE:${stock.symbol}`;
      const q = quotes[key];
      if (!q) return null;
      const { priceInRange, fromOpenPct } = calcMomentum(q);
      return {
        symbol: stock.symbol,
        name: stock.name,
        price: q.last_price,
        change: q.net_change,
        changePct: q.change,
        open: q.ohlc.open,
        high: q.ohlc.high,
        low: q.ohlc.low,
        volume: q.volume,
        priceInDayRange: priceInRange,
        fromOpenPct,
        nearDayHigh: priceInRange > 80,
        nearDayLow: priceInRange < 20,
        bullishMomentum: fromOpenPct > 0.5,
        bearishMomentum: fromOpenPct < -0.5,
      };
    }).filter(Boolean);

    const positionSummary = openPositions.map((p) => {
      const entryValue = p.average_price * p.quantity;
      return {
        symbol: p.tradingsymbol,
        qty: p.quantity,
        avgPrice: p.average_price,
        currentPrice: p.last_price,
        pnl: p.pnl,
        pnlPct: entryValue > 0 ? ((p.pnl / entryValue) * 100).toFixed(2) : "0",
      };
    });

    const recentMistakes = todayTrades
      .filter((t) => t.pnl && parseFloat(t.pnl) < 0)
      .map((t) => ({ symbol: t.symbol, action: t.action, pnl: t.pnl, reasoning: t.aiReasoning.slice(0, 150) }));

    // ── Claude analysis ───────────────────────────────────────────────────
    const systemPrompt = `You are an expert NSE intraday trading AI managing real money. Be conservative and disciplined.

RISK RULES (enforced independently — do not try to manage stop-losses yourself):
- Max position size: ${maxPositionPct}% of capital (₹${(capital * maxPositionPct / 100).toFixed(0)}) per stock
- Max concurrent positions: ${maxConcurrentPos}
- Only trade if confidence >= ${minConfidence}
- Stop-loss and MIS square-off are handled automatically — do NOT exit positions manually
- Remaining daily loss budget: ₹${(maxDailyLoss + state.todayPnl).toFixed(0)} before engine stops

POSITION SIZING: quantity = floor(₹${(capital * maxPositionPct / 100).toFixed(0)} / stock_price)

TECHNICAL SIGNALS:
- priceInDayRange: 0=day low, 100=day high
- fromOpenPct: % move from today's open (momentum)
- nearDayHigh/nearDayLow: key level flags
- changePct: % change vs previous close

STRATEGY: Buy near lows with bullish momentum + volume. Avoid chasing day highs. HOLD if uncertain.`;

    const userPrompt = `STATUS:
- Capital: ₹${capital} | P&L today: ₹${state.todayPnl.toFixed(2)} (${((state.todayPnl / capital) * 100).toFixed(2)}%)
- Open positions: ${openPositions.length}/${maxConcurrentPos} | Daily loss budget left: ₹${(maxDailyLoss + state.todayPnl).toFixed(0)}

POSITIONS: ${JSON.stringify(positionSummary)}
RECENT LOSSES (learn from): ${JSON.stringify(recentMistakes)}

MARKET DATA:
${JSON.stringify(marketData, null, 2)}

Respond ONLY with valid JSON:
{"marketSummary":"...","decisions":[{"symbol":"TCS","action":"BUY","quantity":5,"confidence":0.75,"reasoning":"..."}]}`;

    let aiResponse: { marketSummary?: string; decisions?: Array<{ symbol: string; action: string; quantity: number; confidence: number; reasoning: string }> };
    try {
      const msg = await anthropic.messages.create({
        model: "claude-sonnet-4-6",
        max_tokens: 4096,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      });
      const textBlock = msg.content.find((b: { type: string }) => b.type === "text");
      const raw = textBlock && "text" in textBlock ? (textBlock as { text: string }).text : "{}";
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      aiResponse = jsonMatch ? JSON.parse(jsonMatch[0]) : { decisions: [] };
    } catch (e) {
      state.consecutiveErrors++;
      const msg = `AI analysis failed (${state.consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}): ${String(e)}`;
      await logAiEvent("error", null, msg, null, null, null);
      logger.error({ err: e }, msg);
      if (state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        await triggerKillSwitch(`Claude API failed ${MAX_CONSECUTIVE_ERRORS} times consecutively`);
      }
      return;
    }

    await logAiEvent("market_scan", null,
      `Scan: ${aiResponse.marketSummary ?? "Complete."} | P&L: ₹${state.todayPnl.toFixed(2)} | Positions: ${openPositions.length}/${maxConcurrentPos}`,
      null, null, null);

    // ── Execute decisions ─────────────────────────────────────────────────
    for (const decision of (aiResponse.decisions ?? [])) {
      if (decision.action === "HOLD") continue;

      // Gate: min confidence
      if (decision.confidence < minConfidence) {
        await logAiEvent("skipped", decision.symbol,
          `Skipped ${decision.action} ${decision.symbol}: confidence ${decision.confidence} < minimum ${minConfidence}`,
          null, decision.confidence, "low_confidence");
        continue;
      }

      // Gate: max concurrent positions (BUY only)
      if (decision.action === "BUY" && openPositions.length >= maxConcurrentPos) {
        await logAiEvent("skipped", decision.symbol,
          `Skipped BUY ${decision.symbol}: at max ${maxConcurrentPos} concurrent positions`,
          null, decision.confidence, "max_positions");
        continue;
      }

      // Gate: don't buy something already held
      if (decision.action === "BUY" && openPositions.find((p) => p.tradingsymbol === decision.symbol)) {
        await logAiEvent("skipped", decision.symbol,
          `Skipped BUY ${decision.symbol}: position already open`,
          null, decision.confidence, "duplicate_position");
        continue;
      }

      // ── Idempotency check ──────────────────────────────────────────────
      const dedupeKey = `${decision.action}:${decision.symbol}`;

      // 1. In-memory: already ordered this scan?
      if (currentScanOrderedSymbols.has(dedupeKey)) {
        await logAiEvent("idempotency", decision.symbol,
          `Blocked duplicate ${decision.action} ${decision.symbol} — already ordered in this scan cycle.`,
          null, decision.confidence, "duplicate_scan");
        logger.warn({ symbol: decision.symbol, action: decision.action }, "Idempotency: duplicate order blocked (in-memory)");
        continue;
      }

      // 2. DB: was a matching order placed in the last 6 minutes?
      if (await hasRecentDBOrder(decision.symbol, decision.action)) {
        await logAiEvent("idempotency", decision.symbol,
          `Blocked duplicate ${decision.action} ${decision.symbol} — matching order exists in DB within last 6 minutes.`,
          null, decision.confidence, "duplicate_db");
        logger.warn({ symbol: decision.symbol, action: decision.action }, "Idempotency: duplicate order blocked (DB)");
        continue;
      }

      const q = quotes[`NSE:${decision.symbol}`];
      if (!q) continue;

      const price = q.last_price;
      const maxPositionValue = capital * maxPositionPct / 100;
      const maxQty = Math.floor(maxPositionValue / price);
      const quantity = Math.max(1, Math.min(decision.quantity, maxQty));
      const value = price * quantity;

      await logAiEvent("trade_decision", decision.symbol,
        decision.reasoning,
        `${decision.action} ${quantity} ${decision.symbol} @ ₹${price.toFixed(2)} (conf: ${(decision.confidence * 100).toFixed(0)}%)`,
        decision.confidence, null);

      const [trade] = await db.insert(tradesTable).values({
        symbol: decision.symbol,
        tradingSymbol: decision.symbol,
        action: decision.action.toLowerCase(),
        quantity,
        price: String(price),
        value: String(value),
        aiReasoning: decision.reasoning,
        confidence: String(decision.confidence),
        status: "pending",
      }).returning();

      // ── Register in idempotency lock before placing order ──────────────
      currentScanOrderedSymbols.add(dedupeKey);

      try {
        const orderId = await placeOrder({
          tradingsymbol: decision.symbol,
          exchange: "NSE",
          transaction_type: decision.action === "BUY" ? "BUY" : "SELL",
          quantity,
          order_type: "MARKET",
          product: "MIS",
        });

        await db.update(tradesTable).set({ status: "executed", orderId, executedAt: new Date() })
          .where(eq(tradesTable.id, trade.id));

        state.tradesCount++;
        state.lastAction = `${decision.action} ${quantity} ${decision.symbol} @ ₹${price.toFixed(2)}`;

        await logAiEvent("trade_decision", decision.symbol,
          `✅ Order placed: ${decision.action} ${quantity} ${decision.symbol} @ ₹${price.toFixed(2)} | Order: ${orderId}`,
          `Order ${orderId}`, decision.confidence, "executed");

        logger.info({ symbol: decision.symbol, action: decision.action, quantity, orderId }, "Trade executed");
      } catch (e) {
        // Remove from idempotency lock if order failed so a retry is possible next scan
        currentScanOrderedSymbols.delete(dedupeKey);
        await db.update(tradesTable).set({ status: "failed" }).where(eq(tradesTable.id, trade.id));
        await logAiEvent("error", decision.symbol, `Trade failed: ${String(e)}`, null, null, "failed");
        logger.error({ err: e, symbol: decision.symbol }, "Trade execution failed");
      }
    }

    // Success — reset error counters
    state.consecutiveErrors = 0;
    state.lastAction = `Scan complete — ${state.tradesCount} trades | P&L: ₹${state.todayPnl.toFixed(2)}`;
  } catch (e) {
    state.consecutiveErrors++;
    logger.error({ err: e }, "Scan cycle error");
    await logAiEvent("error", null, `Scan cycle error (${state.consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}): ${String(e)}`, null, null, null);
    if (state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      await triggerKillSwitch(`${MAX_CONSECUTIVE_ERRORS} unhandled scan cycle errors`);
    }
  }
}
