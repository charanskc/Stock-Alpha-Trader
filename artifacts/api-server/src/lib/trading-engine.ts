import { anthropic } from "@workspace/integrations-anthropic-ai";
import { db, tradesTable, aiLogTable, tradingSessionsTable, capitalTable, riskSettingsTable } from "@workspace/db";
import { desc, eq, gte } from "drizzle-orm";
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

interface TradingEngineState {
  isRunning: boolean;
  sessionId: number | null;
  sessionStartedAt: Date | null;
  tradesCount: number;
  todayPnl: number;
  lastAction: string | null;
  nextScanIn: number | null;
  scanInterval: ReturnType<typeof setInterval> | null;
}

const state: TradingEngineState = {
  isRunning: false,
  sessionId: null,
  sessionStartedAt: null,
  tradesCount: 0,
  todayPnl: 0,
  lastAction: null,
  nextScanIn: null,
  scanInterval: null,
};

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

export async function startEngine(capitalAmount?: number): Promise<void> {
  if (state.isRunning) throw new Error("Trading engine already running");

  const session = getZerodhaSession();
  if (!session.isConnected) throw new Error("Not connected to Zerodha");

  // Get or create capital record
  const capital = await db.select().from(capitalTable).limit(1);
  if (capital.length === 0) {
    const amount = capitalAmount ?? 10000;
    await db.insert(capitalTable).values({
      initialAmount: String(amount),
      currentAmount: String(amount),
      currency: "INR",
    });
  } else if (capitalAmount) {
    await db.update(capitalTable).set({
      initialAmount: String(capitalAmount),
      currentAmount: String(capitalAmount),
    }).where(eq(capitalTable.id, capital[0].id));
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

  await logAiEvent("session_start", null,
    "AI trading session started. Safety features active: stop-loss, position sizing, daily loss circuit breaker.",
    null, null, null);

  await runScanCycle();

  const SCAN_INTERVAL_MS = 5 * 60 * 1000;
  state.scanInterval = setInterval(async () => {
    if (!isMarketOpen()) {
      await stopEngine("Market closed");
      return;
    }
    await runScanCycle();
  }, SCAN_INTERVAL_MS);

  state.nextScanIn = SCAN_INTERVAL_MS / 1000;
  logger.info({ sessionId: session_.id }, "Trading engine started");
}

export async function stopEngine(reason = "User requested stop"): Promise<void> {
  if (!state.isRunning) return;

  if (state.scanInterval) {
    clearInterval(state.scanInterval);
    state.scanInterval = null;
  }

  if (state.sessionId) {
    await db.update(tradingSessionsTable)
      .set({
        status: "stopped",
        endedAt: new Date(),
        totalPnl: String(state.todayPnl),
        tradesCount: state.tradesCount,
      })
      .where(eq(tradingSessionsTable.id, state.sessionId));
  }

  await logAiEvent(
    "session_end", null,
    `Session ended. Reason: ${reason}. Total trades: ${state.tradesCount}. Session P&L: ₹${state.todayPnl.toFixed(2)}`,
    null, null, null
  );

  state.isRunning = false;
  state.sessionId = null;
  state.lastAction = `Stopped: ${reason}`;
  state.nextScanIn = null;
  logger.info("Trading engine stopped");
}

async function logAiEvent(
  eventType: string,
  symbol: string | null,
  analysis: string,
  decision: string | null,
  confidence: number | null,
  outcome: string | null
) {
  await db.insert(aiLogTable).values({
    eventType,
    symbol,
    analysis,
    decision,
    confidence: confidence !== null ? String(confidence) : null,
    outcome,
  });
}

/** Calculate a simple momentum score (0-100) from today's OHLC */
function calcMomentum(q: KiteQuote) {
  const range = q.ohlc.high - q.ohlc.low;
  const priceInRange = range > 0 ? ((q.last_price - q.ohlc.low) / range) * 100 : 50;
  const fromOpen = q.ohlc.open > 0 ? ((q.last_price - q.ohlc.open) / q.ohlc.open) * 100 : 0;
  return { priceInRange: Math.round(priceInRange), fromOpenPct: parseFloat(fromOpen.toFixed(2)) };
}

async function runScanCycle() {
  if (!isMarketOpen()) return;

  try {
    state.lastAction = "Scanning market...";
    logger.info("Running AI market scan cycle");

    // Load risk settings and capital
    const [riskSettings, capitalRows] = await Promise.all([
      getRiskSettings(),
      db.select().from(capitalTable).limit(1),
    ]);

    const capital = parseFloat(capitalRows[0]?.currentAmount ?? "10000");
    const stopLossPct = parseFloat(riskSettings.stopLossPercent);
    const maxDailyLossPct = parseFloat(riskSettings.maxDailyLossPercent);
    const maxPositionPct = parseFloat(riskSettings.maxPositionPercent);
    const maxConcurrentPos = parseInt(riskSettings.maxConcurrentPositions);
    const minConfidence = parseFloat(riskSettings.minConfidence);

    // Fetch live positions
    let allPositions: { tradingsymbol: string; quantity: number; average_price: number; last_price: number; pnl: number }[] = [];
    try {
      const pos = await getPositions();
      allPositions = pos.net;
      // Update today's real P&L from broker
      state.todayPnl = allPositions.reduce((s, p) => s + p.pnl, 0);
    } catch {
      logger.warn("Could not fetch positions");
    }

    const openPositions = allPositions.filter((p) => p.quantity > 0);

    // ── CIRCUIT BREAKER: Daily loss limit ──────────────────────────────────
    const maxDailyLoss = capital * maxDailyLossPct / 100;
    if (state.todayPnl <= -maxDailyLoss) {
      const msg = `🛑 CIRCUIT BREAKER: Daily loss ₹${state.todayPnl.toFixed(2)} exceeded limit of ₹${maxDailyLoss.toFixed(2)} (${maxDailyLossPct}% of capital). Engine stopping for the day.`;
      await logAiEvent("circuit_breaker", null, msg, null, null, "triggered");
      logger.warn(msg);
      await stopEngine(`Daily loss limit hit (₹${state.todayPnl.toFixed(2)})`);
      return;
    }

    // ── STOP-LOSS: Auto-exit losing positions ──────────────────────────────
    for (const pos of openPositions) {
      const entryValue = pos.average_price * pos.quantity;
      const pnlPct = entryValue > 0 ? (pos.pnl / entryValue) * 100 : 0;

      if (pnlPct < -stopLossPct) {
        const msg = `🔴 STOP-LOSS triggered for ${pos.tradingsymbol}: down ${pnlPct.toFixed(2)}% (limit: -${stopLossPct}%). Auto-selling ${pos.quantity} shares.`;
        await logAiEvent("stop_loss", pos.tradingsymbol, msg, `SELL ${pos.quantity} ${pos.tradingsymbol}`, null, null);
        logger.warn({ symbol: pos.tradingsymbol, pnlPct }, "Stop-loss triggered");

        try {
          const orderId = await placeOrder({
            tradingsymbol: pos.tradingsymbol,
            exchange: "NSE",
            transaction_type: "SELL",
            quantity: pos.quantity,
            order_type: "MARKET",
            product: "MIS",
          });

          await db.insert(tradesTable).values({
            symbol: pos.tradingsymbol,
            tradingSymbol: pos.tradingsymbol,
            action: "sell",
            quantity: pos.quantity,
            price: String(pos.last_price),
            value: String(pos.last_price * pos.quantity),
            aiReasoning: `Auto stop-loss exit. Position was down ${pnlPct.toFixed(2)}%, exceeding the ${stopLossPct}% stop-loss threshold.`,
            confidence: "1.00",
            status: "executed",
            orderId,
            pnl: String(pos.pnl),
            executedAt: new Date(),
          });

          state.tradesCount++;
          state.lastAction = `STOP-LOSS: Sold ${pos.quantity} ${pos.tradingsymbol}`;
        } catch (e) {
          await logAiEvent("error", pos.tradingsymbol, `Stop-loss order failed: ${String(e)}`, null, null, "failed");
        }
      }
    }

    // Fetch quotes for watchlist
    const kiteSymbols = NSE_WATCHLIST.map((s) => `NSE:${s.symbol}`);
    let quotes: Record<string, KiteQuote> = {};
    try {
      quotes = await getQuotes(kiteSymbols);
    } catch (e) {
      logger.warn({ err: e }, "Could not fetch quotes");
      await logAiEvent("error", null, "Failed to fetch market data from Zerodha", null, null, null);
      return;
    }

    // Get today's trades for learning
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayTrades = await db.select().from(tradesTable)
      .where(gte(tradesTable.createdAt, today))
      .orderBy(desc(tradesTable.createdAt))
      .limit(20);

    // Build enriched market data with technical signals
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
        // Technical signals derived from intraday data
        priceInDayRange: priceInRange,   // 0=at day low, 100=at day high
        fromOpenPct,                      // % move from today's open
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
      .map((t) => ({
        symbol: t.symbol,
        action: t.action,
        pnl: t.pnl,
        reasoning: t.aiReasoning.slice(0, 150),
      }));

    // ── CLAUDE ANALYSIS ────────────────────────────────────────────────────
    const systemPrompt = `You are an expert NSE intraday trading AI managing real money. You must be conservative and disciplined.

RISK RULES (non-negotiable):
- Max position size: ${maxPositionPct}% of capital (₹${(capital * maxPositionPct / 100).toFixed(0)}) per stock
- Max concurrent positions: ${maxConcurrentPos}
- Only trade if confidence >= ${minConfidence}
- Stop-loss is handled automatically at ${stopLossPct}% — do NOT exit positions manually unless there's a strong signal
- Remaining daily loss budget: ₹${(maxDailyLoss + state.todayPnl).toFixed(0)} before circuit breaker triggers
- All trades are MIS (intraday) — squared off by 3:20 PM IST automatically

POSITION SIZING FORMULA:
quantity = floor((capital × maxPositionPct/100) / stock_price)
Example: capital=₹${capital}, maxPositionPct=${maxPositionPct}% → max ₹${(capital * maxPositionPct / 100).toFixed(0)} per trade

TECHNICAL SIGNALS PROVIDED:
- priceInDayRange: 0=at day low, 100=at day high (buy near lows, sell near highs)
- fromOpenPct: % move from today's open (momentum indicator)
- nearDayHigh/nearDayLow: boolean flags for key price levels
- changePct: % change vs previous close

STRATEGY:
- Look for stocks with bullish momentum (fromOpenPct > 0.5%) trading below their day high
- Avoid buying stocks at day highs or in free-fall
- Prefer stocks with high volume confirming the move
- Sell/short stocks showing consistent bearish momentum
- If unsure, return HOLD — capital preservation beats forcing trades
- Learn from recent mistakes and avoid repeating the same patterns`;

    const userPrompt = `CURRENT STATUS:
- Capital: ₹${capital}
- Today's P&L: ₹${state.todayPnl.toFixed(2)} (${((state.todayPnl / capital) * 100).toFixed(2)}%)
- Open positions: ${openPositions.length}/${maxConcurrentPos} slots used
- Daily loss budget remaining: ₹${(maxDailyLoss + state.todayPnl).toFixed(0)}

CURRENT POSITIONS:
${JSON.stringify(positionSummary, null, 2)}

RECENT LOSING TRADES (learn from these):
${JSON.stringify(recentMistakes, null, 2)}

LIVE MARKET DATA WITH TECHNICAL SIGNALS:
${JSON.stringify(marketData, null, 2)}

Analyze and return your decisions. For BUY orders, calculate quantity using: floor(${(capital * maxPositionPct / 100).toFixed(0)} / stock_price). Minimum quantity = 1.

Respond ONLY with valid JSON:
{
  "marketSummary": "brief overall market assessment",
  "decisions": [
    {
      "symbol": "TCS",
      "action": "BUY",
      "quantity": 5,
      "confidence": 0.75,
      "reasoning": "detailed reasoning with specific technical signals referenced"
    }
  ]
}`;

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
      logger.error({ err: e }, "AI analysis failed");
      await logAiEvent("error", null, `AI analysis failed: ${String(e)}`, null, null, null);
      return;
    }

    await logAiEvent(
      "market_scan", null,
      `Market scan: ${aiResponse.marketSummary ?? "Analysis complete."} | P&L today: ₹${state.todayPnl.toFixed(2)} | Open positions: ${openPositions.length}/${maxConcurrentPos}`,
      null, null, null
    );

    // ── EXECUTE DECISIONS ──────────────────────────────────────────────────
    for (const decision of (aiResponse.decisions ?? [])) {
      if (decision.action === "HOLD") continue;

      // Gate: min confidence
      if (decision.confidence < minConfidence) {
        await logAiEvent("skipped", decision.symbol,
          `Skipped ${decision.action} ${decision.symbol}: confidence ${decision.confidence} below minimum ${minConfidence}`,
          null, decision.confidence, "skipped_low_confidence");
        continue;
      }

      // Gate: max concurrent positions (only block new BUYs)
      if (decision.action === "BUY" && openPositions.length >= maxConcurrentPos) {
        await logAiEvent("skipped", decision.symbol,
          `Skipped BUY ${decision.symbol}: already at max ${maxConcurrentPos} concurrent positions`,
          null, decision.confidence, "skipped_max_positions");
        continue;
      }

      // Gate: don't buy a stock we already hold
      if (decision.action === "BUY" && openPositions.find((p) => p.tradingsymbol === decision.symbol)) {
        await logAiEvent("skipped", decision.symbol,
          `Skipped BUY ${decision.symbol}: position already open`,
          null, decision.confidence, "skipped_duplicate");
        continue;
      }

      const q = quotes[`NSE:${decision.symbol}`];
      if (!q) continue;

      const price = q.last_price;

      // Recalculate quantity to enforce position sizing (override AI's suggestion if too large)
      const maxPositionValue = capital * maxPositionPct / 100;
      const maxQty = Math.floor(maxPositionValue / price);
      const quantity = Math.max(1, Math.min(decision.quantity, maxQty));
      const value = price * quantity;

      await logAiEvent(
        "trade_decision", decision.symbol,
        decision.reasoning,
        `${decision.action} ${quantity} ${decision.symbol} @ ₹${price.toFixed(2)} (confidence: ${(decision.confidence * 100).toFixed(0)}%)`,
        decision.confidence, null
      );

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

      try {
        const orderId = await placeOrder({
          tradingsymbol: decision.symbol,
          exchange: "NSE",
          transaction_type: decision.action === "BUY" ? "BUY" : "SELL",
          quantity,
          order_type: "MARKET",
          product: "MIS",
        });

        await db.update(tradesTable).set({
          status: "executed",
          orderId,
          executedAt: new Date(),
        }).where(eq(tradesTable.id, trade.id));

        state.tradesCount++;
        state.lastAction = `${decision.action} ${quantity} ${decision.symbol} @ ₹${price.toFixed(2)}`;

        await logAiEvent(
          "trade_decision", decision.symbol,
          `✅ Order placed: ${decision.action} ${quantity} ${decision.symbol} @ ₹${price.toFixed(2)} | Order ID: ${orderId}`,
          `Order ${orderId} executed`, decision.confidence, "executed"
        );

        logger.info({ symbol: decision.symbol, action: decision.action, quantity, orderId }, "Trade executed");
      } catch (e) {
        await db.update(tradesTable).set({ status: "failed" }).where(eq(tradesTable.id, trade.id));
        await logAiEvent("error", decision.symbol, `Trade failed: ${String(e)}`, null, null, "failed");
        logger.error({ err: e, symbol: decision.symbol }, "Trade execution failed");
      }
    }

    state.lastAction = `Scan complete — ${state.tradesCount} trades today | P&L: ₹${state.todayPnl.toFixed(2)}`;
  } catch (e) {
    logger.error({ err: e }, "Scan cycle error");
    await logAiEvent("error", null, `Scan cycle error: ${String(e)}`, null, null, null);
  }
}
