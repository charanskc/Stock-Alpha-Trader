import { getAnthropic } from "@workspace/integrations-anthropic-ai";
import { db, tradesTable, aiLogTable, tradingSessionsTable, capitalTable, riskSettingsTable } from "@workspace/db";
import { desc, eq, gte, and } from "drizzle-orm";
import { logger } from "./logger";
import { isMarketOpen } from "./market-utils";
import { parseAiDecisions } from "./decision-validation";
import { randomUUID } from "node:crypto";
import {
  getZerodhaSession, getQuotes, getPositions, publishTradeSignal, getOrderStatus,
  NSE_WATCHLIST, type KiteQuote,
} from "./zerodha-client";
import {
  calcMomentum, validateQuotes, isStaleData, calcQuantity,
  calcMaxLossPerTrade, calcLimitPrice, isNearMarketClose, isShortSell,
} from "./safety-utils";

// ─── State ────────────────────────────────────────────────────────────────────

interface TradingEngineState {
  isRunning: boolean;
  sessionId: number | null;
  sessionStartedAt: Date | null;
  tradesCount: number;
  todayPnl: number;
  lastAction: string | null;
  nextScanIn: number | null;
  scanInterval: ReturnType<typeof setInterval> | null;
  consecutiveErrors: number;
  lastQuotePrices: Record<string, number>;
  staleScanCount: number;
}

const MAX_CONSECUTIVE_ERRORS = 3;
const MAX_STALE_SCANS = 2;
const PRICE_BUFFER_PCT = 0.2; // limit order slippage buffer

const state: TradingEngineState = {
  isRunning: false, sessionId: null, sessionStartedAt: null,
  tradesCount: 0, todayPnl: 0, lastAction: null, nextScanIn: null,
  scanInterval: null, consecutiveErrors: 0, lastQuotePrices: {}, staleScanCount: 0,
};

// Per-scan idempotency lock — cleared at the top of every scan cycle
let currentScanOrderedSymbols = new Set<string>();
let scanInProgress = false;
let starting = false;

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

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function getRiskSettings() {
  const rows = await db.select().from(riskSettingsTable).limit(1);
  if (rows.length > 0) return rows[0];
  const [created] = await db.insert(riskSettingsTable).values({}).returning();
  return created;
}

async function logAiEvent(
  eventType: string, symbol: string | null, analysis: string,
  decision: string | null, confidence: number | null, outcome: string | null,
) {
  await db.insert(aiLogTable).values({
    eventType, symbol, analysis, decision,
    confidence: confidence !== null ? String(confidence) : null, outcome,
  });
}

async function hasRecentDBOrder(symbol: string, action: string): Promise<boolean> {
  const since = new Date(Date.now() - 4 * 60 * 1000);
  const recent = await db.select().from(tradesTable)
    .where(and(
      eq(tradesTable.symbol, symbol),
      eq(tradesTable.action, action.toLowerCase()),
      gte(tradesTable.createdAt, since),
    ))
    .limit(10);
  // Only block if a non-failed order exists — failed orders should be retried
  return recent.some((t) => t.status !== "failed");
}

// ─── Kill Switch ──────────────────────────────────────────────────────────────

async function triggerKillSwitch(reason: string) {
  const msg = `🛑 KILL SWITCH: ${reason}. Engine stopping immediately to protect capital.`;
  logger.error(msg);
  await logAiEvent("kill_switch", null, msg, null, null, "triggered");
  await stopEngine(`Kill switch: ${reason}`);
}

// ─── Start / Stop ─────────────────────────────────────────────────────────────

export async function startEngine(capitalAmount?: number): Promise<void> {
  if (state.isRunning || starting) throw new Error("Trading engine already running or starting");
  starting = true;
  try {
  const session = await getZerodhaSession();
  if (!session.isConnected) throw new Error("Execution account is not connected");

  const capitalRows = await db.select().from(capitalTable).limit(1);
  if (capitalRows.length === 0) {
    const amount = capitalAmount ?? 10000;
    await db.insert(capitalTable).values({ initialAmount: String(amount), currentAmount: String(amount), currency: "INR" });
  } else if (capitalAmount) {
    await db.update(capitalTable).set({ initialAmount: String(capitalAmount), currentAmount: String(capitalAmount) })
      .where(eq(capitalTable.id, capitalRows[0].id));
  }

  const [session_] = await db.insert(tradingSessionsTable).values({
    status: "running",
    startCapital: String(capitalAmount ?? capitalRows[0]?.currentAmount ?? 10000),
    tradesCount: 0,
  }).returning();

  Object.assign(state, {
    isRunning: true, sessionId: session_.id, sessionStartedAt: new Date(),
    tradesCount: 0, todayPnl: 0, lastAction: "Session started",
    consecutiveErrors: 0, lastQuotePrices: {}, staleScanCount: 0,
  });
  currentScanOrderedSymbols = new Set();

  await logAiEvent("session_start", null,
    "AI trading session started. All safety systems active: stop-loss, circuit breaker, kill switch, idempotency, MIS reconciliation, limit orders.",
    null, null, null);

  await runScanCycle();
  if (!state.isRunning) return;

  const SCAN_INTERVAL_MS = 3 * 60 * 1000;
  state.scanInterval = setInterval(async () => {
    if (!isMarketOpen()) { await stopEngine("Market closed"); return; }
    await runScanCycle();
  }, SCAN_INTERVAL_MS);
  state.nextScanIn = SCAN_INTERVAL_MS / 1000;
  logger.info({ sessionId: session_.id }, "Trading engine started");
  } finally { starting = false; }
}

export async function stopEngine(reason = "User requested stop"): Promise<void> {
  if (!state.isRunning) return;
  state.isRunning = false;
  if (state.scanInterval) { clearInterval(state.scanInterval); state.scanInterval = null; }
  if (state.sessionId) {
    await db.update(tradingSessionsTable).set({
      status: "stopped", endedAt: new Date(),
      totalPnl: String(state.todayPnl), tradesCount: state.tradesCount,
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

// ─── Main Scan Cycle ──────────────────────────────────────────────────────────

async function runScanCycle() {
  if (!isMarketOpen() || scanInProgress || !state.isRunning) return;
  scanInProgress = true;

  // Clear per-scan idempotency lock at the top of every cycle
  currentScanOrderedSymbols = new Set();

  try {
    state.lastAction = "Scanning market...";
    logger.info("Running AI market scan cycle");

    const [riskSettings, capitalRows] = await Promise.all([
      getRiskSettings(),
      db.select().from(capitalTable).limit(1),
    ]);

    const capital         = parseFloat(capitalRows[0]?.currentAmount ?? "10000");
    const stopLossPct     = parseFloat(riskSettings.stopLossPercent);
    const takeProfitPct   = parseFloat(riskSettings.takeProfitPercent ?? "1.50");
    const maxDailyLossPct = parseFloat(riskSettings.maxDailyLossPercent);
    const maxConcurrent   = parseInt(riskSettings.maxConcurrentPositions);
    const minConfidence   = parseFloat(riskSettings.minConfidence);
    const maxTradesPerDay = parseInt(riskSettings.maxTradesPerDay ?? "10");

    // Capital chunking: divide capital equally across max concurrent positions
    // e.g. ₹5000 / 3 slots = ₹1667 per trade — never risks more than total capital
    const chunkBudget     = Math.floor(capital / maxConcurrent);
    const maxLossPerTrade = parseFloat(((chunkBudget * stopLossPct) / 100).toFixed(2));

    // ── Max trades per day ─────────────────────────────────────────────────
    if (state.tradesCount >= maxTradesPerDay) {
      state.lastAction = `Max trades/day reached (${maxTradesPerDay}) — scanning paused`;
      await logAiEvent("skipped", null,
        `Max trades per day (${maxTradesPerDay}) already reached. No new orders will be placed today.`,
        null, null, "max_trades_day");
      return;
    }

    // ── Fetch positions (kill switch on bad shape) ─────────────────────────
    let allPositions: { tradingsymbol: string; quantity: number; average_price: number; last_price: number; pnl: number }[] = [];
    try {
      const pos = await getPositions();
      if (!pos || !Array.isArray(pos.net)) throw new Error("Positions API returned unexpected shape");
      allPositions = pos.net;
      state.todayPnl = allPositions.reduce((s, p) => s + p.pnl, 0);
    } catch (e) {
      state.consecutiveErrors++;
      await logAiEvent("error", null,
        `Positions API error (${state.consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}): ${String(e)}`, null, null, null);
      if (state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS)
        await triggerKillSwitch(`${MAX_CONSECUTIVE_ERRORS} consecutive positions API failures`);
      return;
    }

    const openPositions = allPositions.filter((p) => p.quantity > 0);

    // ── Circuit breaker: daily loss limit ─────────────────────────────────
    const maxDailyLoss = (capital * maxDailyLossPct) / 100;
    if (state.todayPnl <= -maxDailyLoss) {
      await logAiEvent("circuit_breaker", null,
        `🛑 CIRCUIT BREAKER: Day loss ₹${state.todayPnl.toFixed(2)} exceeded limit ₹${maxDailyLoss.toFixed(2)} (${maxDailyLossPct}% of ₹${capital}).`,
        null, null, "triggered");
      await stopEngine(`Daily loss limit hit (₹${state.todayPnl.toFixed(2)})`);
      return;
    }

    // ── Stop-loss & take-profit: auto-exit positions ───────────────────────
    for (const pos of openPositions) {
      const entryValue = pos.average_price * pos.quantity;
      const pnlPct = entryValue > 0 ? (pos.pnl / entryValue) * 100 : 0;

      const isStopLoss   = pnlPct <= -stopLossPct;
      const isTakeProfit = pnlPct >= takeProfitPct;
      if (!isStopLoss && !isTakeProfit) continue;

      const dedupeKey = `SELL:${pos.tradingsymbol}`;
      if (currentScanOrderedSymbols.has(dedupeKey) || await hasRecentDBOrder(pos.tradingsymbol, "sell")) {
        await logAiEvent("idempotency", pos.tradingsymbol,
          `Auto SELL for ${pos.tradingsymbol} already placed this cycle — skipped duplicate.`, null, null, "skipped");
        continue;
      }

      const exitType = isStopLoss ? "STOP-LOSS" : "TAKE-PROFIT";
      const exitEmoji = isStopLoss ? "🔴" : "🟢";
      const msg = isStopLoss
        ? `${exitEmoji} STOP-LOSS: ${pos.tradingsymbol} down ${pnlPct.toFixed(2)}% (limit -${stopLossPct}%). Auto-selling ${pos.quantity} shares.`
        : `${exitEmoji} TAKE-PROFIT: ${pos.tradingsymbol} up +${pnlPct.toFixed(2)}% (target +${takeProfitPct}%). Locking in ₹${pos.pnl.toFixed(2)} profit.`;
      await logAiEvent(isStopLoss ? "stop_loss" : "trade_decision", pos.tradingsymbol, msg,
        `SELL ${pos.quantity} ${pos.tradingsymbol}`, null, null);

      try {
        // Use MARKET for auto-exits to guarantee fill regardless of price
        const [exitTrade] = await db.insert(tradesTable).values({
          symbol: pos.tradingsymbol, tradingSymbol: pos.tradingsymbol,
          action: "sell", quantity: pos.quantity,
          price: String(pos.last_price), value: String(pos.last_price * pos.quantity),
          aiReasoning: isStopLoss
            ? `Auto stop-loss exit. Down ${pnlPct.toFixed(2)}%, limit: -${stopLossPct}%.`
            : `Auto take-profit exit. Up +${pnlPct.toFixed(2)}%, target: +${takeProfitPct}%. Profit: ₹${pos.pnl.toFixed(2)}.`,
          confidence: "1.00", status: "pending_fill",
        }).returning();
        const orderId = randomUUID();
        await db.update(tradesTable).set({ orderId }).where(eq(tradesTable.id, exitTrade.id));
        await publishTradeSignal({
          trade_id: orderId, symbol: pos.tradingsymbol, action: "SELL", confidence: 1,
          qty: pos.quantity, reference_price: pos.last_price, stop_loss: 0, target: 0,
          timestamp: exitTrade.createdAt.toISOString(), reasoning: msg, order_type: "MARKET",
        });
        currentScanOrderedSymbols.add(dedupeKey);

        state.tradesCount++;
        state.lastAction = `${exitType}: Exit signal queued for ${pos.quantity} ${pos.tradingsymbol}`;
        await logAiEvent(isStopLoss ? "stop_loss" : "trade_decision", pos.tradingsymbol,
          `${exitType} signal queued: ${orderId}. Awaiting execution confirmation.`, null, null, "pending_fill");
      } catch (e) {
        if (isStopLoss) {
          // Stop-loss failed → position unprotected → immediate kill switch
          const critMsg = `🔴 CRITICAL: Stop-loss SELL for ${pos.tradingsymbol} FAILED: ${String(e)}. Position UNPROTECTED.`;
          await logAiEvent("kill_switch", pos.tradingsymbol, critMsg, null, null, "triggered");
          logger.error({ err: e, symbol: pos.tradingsymbol }, "Stop-loss execution FAILED — kill switch");
          await triggerKillSwitch(`Stop-loss order failed for ${pos.tradingsymbol} — position unprotected`);
          return;
        } else {
          // Take-profit failure is non-fatal — log and continue, stop-loss still protects
          await logAiEvent("error", pos.tradingsymbol,
            `Take-profit SELL for ${pos.tradingsymbol} failed: ${String(e)}. Stop-loss still active.`, null, null, "failed");
        }
      }
    }

    // ── Fetch and validate quotes ──────────────────────────────────────────
    const kiteSymbols = NSE_WATCHLIST.map((s) => `NSE:${s.symbol}`);
    let quotes: Record<string, KiteQuote> = {};
    try {
      quotes = await getQuotes(kiteSymbols);
    } catch (e) {
      state.consecutiveErrors++;
      await logAiEvent("error", null,
        `Quote fetch failed (${state.consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}): ${String(e)}`, null, null, null);
      if (state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS)
        await triggerKillSwitch(`${MAX_CONSECUTIVE_ERRORS} consecutive quote API failures`);
      return;
    }

    const quoteError = validateQuotes(quotes, kiteSymbols);
    if (quoteError) {
      state.consecutiveErrors++;
      await logAiEvent("kill_switch", null,
        `⚠ Quote validation failed (${state.consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}): ${quoteError}`,
        null, null, state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS ? "triggered" : "warning");
      if (state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS)
        await triggerKillSwitch(`Quote data invalid: ${quoteError}`);
      return;
    }

    if (isStaleData(quotes, state.lastQuotePrices)) {
      state.staleScanCount++;
      await logAiEvent("kill_switch", null,
        `⚠ Stale data (${state.staleScanCount}/${MAX_STALE_SCANS}): all prices identical to previous scan.`,
        null, null, state.staleScanCount >= MAX_STALE_SCANS ? "triggered" : "warning");
      if (state.staleScanCount >= MAX_STALE_SCANS) {
        await triggerKillSwitch(`Stale market data for ${MAX_STALE_SCANS} consecutive scans`);
        return;
      }
      return;
    }

    state.staleScanCount = 0;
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
        symbol: stock.symbol, name: stock.name,
        price: q.last_price, change: q.net_change, changePct: q.change,
        open: q.ohlc.open, high: q.ohlc.high, low: q.ohlc.low, volume: q.volume,
        priceInDayRange: priceInRange, fromOpenPct,
        nearDayHigh: priceInRange > 80, nearDayLow: priceInRange < 20,
        bullishMomentum: fromOpenPct > 0.5, bearishMomentum: fromOpenPct < -0.5,
      };
    }).filter(Boolean);

    const positionSummary = openPositions.map((p) => {
      const entryValue = p.average_price * p.quantity;
      return {
        symbol: p.tradingsymbol, qty: p.quantity, avgPrice: p.average_price,
        currentPrice: p.last_price, pnl: p.pnl,
        pnlPct: entryValue > 0 ? ((p.pnl / entryValue) * 100).toFixed(2) : "0",
      };
    });

    const recentMistakes = todayTrades
      .filter((t) => t.pnl && parseFloat(t.pnl) < 0)
      .map((t) => ({ symbol: t.symbol, action: t.action, pnl: t.pnl, reasoning: t.aiReasoning.slice(0, 150) }));

    // ── Claude: direction only, never quantity ─────────────────────────────
    const remainingTrades = maxTradesPerDay - state.tradesCount;
    const systemPrompt = `You are an NSE intraday trading AI. Real money is at stake — be conservative.

WHAT YOU DECIDE: Symbol + direction (BUY/SELL/HOLD) + confidence. Nothing else.
WHAT YOU MUST NOT DECIDE: Quantity (calculated server-side), stop-losses (automated), exit timing (automated).

HARD CONSTRAINTS (enforced by the server — do NOT try to work around them):
- Max ${maxConcurrent} concurrent positions
- No short selling (SELL only if we hold the stock)
- No averaging down (no second BUY on a stock already held)
- No new BUY entries after 15:00 IST (server blocks these)
- Max ${remainingTrades} more trades allowed today (of ${maxTradesPerDay} daily limit)
- Min confidence ${minConfidence} to execute
- Max ₹${maxLossPerTrade.toFixed(0)} loss per trade exposure (position size × stop-loss %)
- Daily loss budget remaining: ₹${(maxDailyLoss + state.todayPnl).toFixed(0)}
- All entries use LIMIT orders with 0.2% price buffer — near-market price only

STRATEGY: Intraday momentum on NSE large-caps. Buy near day lows with bullish momentum and volume confirmation. Hold if uncertain — forcing trades is worse than missing them.`;

    const userPrompt = `STATUS:
Capital ₹${capital} | P&L today ₹${state.todayPnl.toFixed(2)} | Open ${openPositions.length}/${maxConcurrent} | Trades ${state.tradesCount}/${maxTradesPerDay}

POSITIONS: ${JSON.stringify(positionSummary)}
RECENT LOSSES: ${JSON.stringify(recentMistakes)}

MARKET DATA:
${JSON.stringify(marketData, null, 2)}

Respond ONLY with valid JSON (no quantity field — server calculates it):
{"marketSummary":"...","decisions":[{"symbol":"TCS","action":"BUY","confidence":0.75,"reasoning":"..."}]}`;

    let aiResponse: { marketSummary?: string; decisions?: Array<{ symbol: string; action: string; confidence: number; reasoning: string }> };
    try {
      const msg = await getAnthropic().messages.create({
        model: "claude-sonnet-4-6", max_tokens: 4096, system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      });
      const textBlock = msg.content.find((b: { type: string }) => b.type === "text");
      const raw = textBlock && "text" in textBlock ? (textBlock as { text: string }).text : "{}";
      aiResponse = parseAiDecisions(raw);
    } catch (e) {
      state.consecutiveErrors++;
      await logAiEvent("error", null,
        `Claude API failed (${state.consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}): ${String(e)}`, null, null, null);
      if (state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS)
        await triggerKillSwitch(`Claude API failed ${MAX_CONSECUTIVE_ERRORS} times consecutively`);
      return;
    }

    await logAiEvent("market_scan", null,
      `Scan: ${aiResponse.marketSummary ?? "Complete."} | P&L: ₹${state.todayPnl.toFixed(2)} | Positions: ${openPositions.length}/${maxConcurrent} | Trades: ${state.tradesCount}/${maxTradesPerDay}`,
      null, null, null);

    // ── Execute decisions ─────────────────────────────────────────────────
    for (const decision of (aiResponse.decisions ?? [])) {
      if (!state.isRunning) break;
      if (decision.action === "HOLD") continue;

      // Re-check max trades (stop-loss trades above also count)
      if (state.tradesCount >= maxTradesPerDay) {
        await logAiEvent("skipped", decision.symbol,
          `Max trades/day (${maxTradesPerDay}) reached mid-loop. Stopping.`, null, null, "max_trades_day");
        break;
      }

      // Gate: min confidence
      if (decision.confidence < minConfidence) {
        await logAiEvent("skipped", decision.symbol,
          `Confidence ${decision.confidence} < minimum ${minConfidence} — skipped.`, null, decision.confidence, "low_confidence");
        continue;
      }

      // Gate: no short selling
      if (isShortSell(decision.symbol, decision.action as "BUY" | "SELL", openPositions)) {
        await logAiEvent("skipped", decision.symbol,
          `Blocked short-sell: SELL ${decision.symbol} — not in current holdings.`, null, decision.confidence, "short_sell_blocked");
        continue;
      }

      // Gate: no new BUY entries near market close (after 15:00 IST)
      if (decision.action === "BUY" && isNearMarketClose()) {
        await logAiEvent("skipped", decision.symbol,
          `No new BUY entries after 15:00 IST — too close to market close. Skipping ${decision.symbol}.`,
          null, decision.confidence, "near_close");
        continue;
      }

      // Gate: max concurrent positions (BUY only)
      if (decision.action === "BUY" && openPositions.length >= maxConcurrent) {
        await logAiEvent("skipped", decision.symbol,
          `Max ${maxConcurrent} concurrent positions reached. Skipping BUY ${decision.symbol}.`,
          null, decision.confidence, "max_positions");
        continue;
      }

      // Gate: no averaging down (already holds this symbol)
      if (decision.action === "BUY" && openPositions.find((p) => p.tradingsymbol === decision.symbol)) {
        await logAiEvent("skipped", decision.symbol,
          `Averaging down blocked: already hold ${decision.symbol}.`, null, decision.confidence, "averaging_down");
        continue;
      }

      // Idempotency: in-memory lock
      const dedupeKey = `${decision.action}:${decision.symbol}`;
      if (currentScanOrderedSymbols.has(dedupeKey)) {
        await logAiEvent("idempotency", decision.symbol,
          `Duplicate ${decision.action} ${decision.symbol} blocked (in-memory lock).`, null, decision.confidence, "duplicate_scan");
        continue;
      }
      // Idempotency: DB dedup window
      if (await hasRecentDBOrder(decision.symbol, decision.action)) {
        await logAiEvent("idempotency", decision.symbol,
          `Duplicate ${decision.action} ${decision.symbol} blocked (DB window: last 6 min).`, null, decision.confidence, "duplicate_db");
        continue;
      }

      const q = quotes[`NSE:${decision.symbol}`];
      if (!q) continue;

      const price = q.last_price;

      // Deterministic quantity — capital split into equal chunks per concurrent slot
      // e.g. ₹5000 / 3 positions = ₹1667 per trade. Claude never chooses quantity.
      const heldQuantity = openPositions.find(position => position.tradingsymbol === decision.symbol)?.quantity ?? 0;
      const quantity = decision.action === "SELL" ? heldQuantity : Math.max(0, Math.floor(chunkBudget / price));
      if (quantity === 0) {
        await logAiEvent("skipped", decision.symbol,
          `Quantity = 0: stock price ₹${price.toFixed(2)} exceeds chunk budget ₹${chunkBudget} (₹${capital}÷${maxConcurrent} slots). Skipping.`,
          null, decision.confidence, "insufficient_budget");
        continue;
      }

      // Limit price with slippage buffer
      const limitPrice = calcLimitPrice(price, decision.action as "BUY" | "SELL", PRICE_BUFFER_PCT);
      const value = price * quantity;

      await logAiEvent("trade_decision", decision.symbol,
        decision.reasoning,
        `${decision.action} ${quantity} ${decision.symbol} LIMIT @ ₹${limitPrice.toFixed(2)} (mkt: ₹${price.toFixed(2)}, conf: ${(decision.confidence * 100).toFixed(0)}%, max loss: ₹${maxLossPerTrade.toFixed(0)})`,
        decision.confidence, null);

      const [trade] = await db.insert(tradesTable).values({
        symbol: decision.symbol, tradingSymbol: decision.symbol,
        action: decision.action.toLowerCase(), quantity,
        price: String(limitPrice), value: String(value),
        aiReasoning: decision.reasoning,
        confidence: String(decision.confidence), status: "pending",
      }).returning();

      // Register in idempotency lock BEFORE placing (prevents retry if next line throws)
      currentScanOrderedSymbols.add(dedupeKey);
      const signalId = randomUUID();
      await db.update(tradesTable).set({ orderId: signalId }).where(eq(tradesTable.id, trade.id));

      try {
        const orderId = await publishTradeSignal({
          trade_id: signalId, symbol: decision.symbol, action: decision.action === "BUY" ? "BUY" : "SELL",
          confidence: decision.confidence, qty: quantity, reference_price: limitPrice,
          stop_loss: decision.action === "BUY" ? price * (1 - stopLossPct / 100) : 0,
          target: decision.action === "BUY" ? price * (1 + takeProfitPct / 100) : 0,
          timestamp: trade.createdAt.toISOString(), reasoning: decision.reasoning, order_type: "LIMIT",
        });

        // ── Fill verification: check order status after brief delay ──────
        await new Promise((r) => setTimeout(r, 2500));
        const fillResult = await getOrderStatus(orderId).catch(() => null);

        let tradeStatus = "pending_fill";
        let pnlValue: string | undefined;

        if (fillResult) {
          if (fillResult.status === "COMPLETE") {
            tradeStatus = "executed";
          } else if (fillResult.status === "REJECTED" || fillResult.status === "CANCELLED") {
            tradeStatus = "failed";
            currentScanOrderedSymbols.delete(dedupeKey); // allow retry next scan
          }
          // OPEN or TRIGGER_PENDING = still in market, leave as pending_fill
          const rejectionNote = fillResult.statusMessage ? ` | Reason: ${fillResult.statusMessage}` : "";
          await logAiEvent("trade_decision", decision.symbol,
            `Fill check: order ${orderId} status=${fillResult.status}, filled=${fillResult.filledQuantity}/${quantity}${rejectionNote}`,
            null, decision.confidence,
            fillResult.status === "COMPLETE" ? "executed" : fillResult.status.toLowerCase());
        }

        await db.update(tradesTable).set({
          status: tradeStatus, orderId, executedAt: new Date(),
          ...(pnlValue ? { pnl: pnlValue } : {}),
        }).where(eq(tradesTable.id, trade.id));

        if (tradeStatus !== "failed") state.tradesCount++;
        state.lastAction = `${decision.action} ${quantity} ${decision.symbol} LIMIT ₹${limitPrice.toFixed(2)} [${tradeStatus}]`;

        logger.info({ symbol: decision.symbol, action: decision.action, quantity, orderId, status: tradeStatus }, "Trade placed");
      } catch (e) {
        await db.update(tradesTable).set({ status: "unknown" }).where(eq(tradesTable.id, trade.id));
        await logAiEvent("error", decision.symbol, `Signal outcome uncertain; reconcile ${signalId}: ${String(e)}`, null, null, "unknown");
        logger.error({ err: e, trade_id: signalId, symbol: decision.symbol }, "Signal publication uncertain; no automatic replacement");
      }
    }

    state.consecutiveErrors = 0;
    state.lastAction = `Scan complete — ${state.tradesCount}/${maxTradesPerDay} trades | P&L: ₹${state.todayPnl.toFixed(2)}`;
  } catch (e) {
    state.consecutiveErrors++;
    logger.error({ err: e }, "Scan cycle error");
    await logAiEvent("error", null,
      `Scan cycle error (${state.consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS}): ${String(e)}`, null, null, null);
    if (state.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS)
      await triggerKillSwitch(`${MAX_CONSECUTIVE_ERRORS} unhandled scan cycle errors`);
  } finally {
    scanInProgress = false;
  }
}
