import { anthropic } from "@workspace/integrations-anthropic-ai";
import { db, tradesTable, aiLogTable, tradingSessionsTable, capitalTable } from "@workspace/db";
import { desc, eq, and, gte } from "drizzle-orm";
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

export async function startEngine(capitalAmount?: number): Promise<void> {
  if (state.isRunning) throw new Error("Trading engine already running");

  const session = getZerodhaSession();
  if (!session.isConnected) throw new Error("Not connected to Zerodha");

  // Get or create capital record
  let capital = await db.select().from(capitalTable).limit(1);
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

  // Start session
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

  await logAiEvent("session_start", null, "AI trading session started. Beginning market analysis for NSE large-cap stocks.", null, null, null);

  // Run immediately then every 5 minutes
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
    "session_end",
    null,
    `AI trading session ended. Reason: ${reason}. Total trades: ${state.tradesCount}. Session P&L: ₹${state.todayPnl.toFixed(2)}`,
    null,
    null,
    null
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

async function runScanCycle() {
  if (!isMarketOpen()) return;

  try {
    state.lastAction = "Scanning market...";
    logger.info("Running AI market scan cycle");

    // Get current positions to understand what we hold
    let positions: { tradingsymbol: string; quantity: number; average_price: number; last_price: number; pnl: number }[] = [];
    try {
      const pos = await getPositions();
      positions = pos.net.filter((p) => p.quantity > 0);
    } catch {
      logger.warn("Could not fetch positions, proceeding without");
    }

    // Get quotes for watchlist
    const kiteSymbols = NSE_WATCHLIST.map((s) => `NSE:${s.symbol}`);
    let quotes: Record<string, KiteQuote> = {};
    try {
      quotes = await getQuotes(kiteSymbols);
    } catch (e) {
      logger.warn({ err: e }, "Could not fetch quotes");
      await logAiEvent("error", null, "Failed to fetch market data from Zerodha", null, null, null);
      return;
    }

    // Get capital info
    const capitalRows = await db.select().from(capitalTable).limit(1);
    const capital = capitalRows[0];

    // Get today's trades to review mistakes
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayTrades = await db.select().from(tradesTable)
      .where(gte(tradesTable.createdAt, today))
      .orderBy(desc(tradesTable.createdAt))
      .limit(20);

    // Build market data summary for AI
    const marketData = NSE_WATCHLIST.map((stock) => {
      const key = `NSE:${stock.symbol}`;
      const q = quotes[key];
      if (!q) return null;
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
      };
    }).filter(Boolean);

    const positionSummary = positions.map((p) => ({
      symbol: p.tradingsymbol,
      qty: p.quantity,
      avgPrice: p.average_price,
      currentPrice: p.last_price,
      pnl: p.pnl,
    }));

    const recentMistakes = todayTrades
      .filter((t) => t.pnl && parseFloat(t.pnl) < 0)
      .map((t) => ({
        symbol: t.symbol,
        action: t.action,
        pnl: t.pnl,
        reasoning: t.aiReasoning.slice(0, 100),
      }));

    // Call Claude for market analysis and trade decisions
    const systemPrompt = `You are an expert NSE stock trading AI with deep knowledge of:
- Technical analysis (RSI, MACD, moving averages, Bollinger bands, candlestick patterns)
- Fundamental analysis for Indian markets
- NSE market microstructure and liquidity
- Risk management and position sizing
- Indian economic context and sector rotation

Your goal: maximize returns on the allocated capital while managing risk carefully.
Rules:
1. Never risk more than 5% of capital on a single trade
2. Consider intraday momentum and volume for MIS (intraday) trades
3. Always provide clear reasoning for every decision
4. Learn from past mistakes - if a pattern caused losses, avoid it
5. Only trade highly liquid large-cap NSE stocks
6. Consider the time of day - early morning is volatile, 11-1pm is stable, closing hours show reversal signals`;

    const userPrompt = `Available capital: ₹${capital?.currentAmount ?? "unknown"}
Current positions: ${JSON.stringify(positionSummary)}
Recent losing trades to learn from: ${JSON.stringify(recentMistakes)}

Current market data:
${JSON.stringify(marketData, null, 2)}

Analyze the market and decide which stocks to BUY or SELL (or HOLD if nothing looks good).
For each potential trade, provide:
1. Symbol and action (BUY/SELL/HOLD)
2. Quantity (based on risk rules - max 5% capital per trade)
3. Confidence score (0-1)
4. Detailed reasoning including technical signals

Respond as JSON:
{
  "marketSummary": "brief overall market assessment",
  "decisions": [
    {
      "symbol": "TCS",
      "action": "BUY",
      "quantity": 5,
      "confidence": 0.75,
      "reasoning": "detailed reasoning..."
    }
  ]
}`;

    let aiResponse;
    try {
      const msg = await anthropic.messages.create({
        model: "claude-sonnet-4-6",
        max_tokens: 8192,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      });

      const textBlock = msg.content.find((b: { type: string }) => b.type === "text");
      const raw = textBlock && "text" in textBlock ? (textBlock as { text: string }).text : "{}";

      // Extract JSON from response
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      aiResponse = jsonMatch ? JSON.parse(jsonMatch[0]) : { decisions: [] };
    } catch (e) {
      logger.error({ err: e }, "AI analysis failed");
      await logAiEvent("error", null, `AI analysis failed: ${String(e)}`, null, null, null);
      return;
    }

    // Log the market scan
    await logAiEvent(
      "market_scan",
      null,
      `Market scan complete. ${aiResponse.marketSummary ?? "Analysis complete."} Found ${aiResponse.decisions?.length ?? 0} potential trades.`,
      null,
      null,
      null
    );

    // Execute trade decisions
    for (const decision of (aiResponse.decisions ?? [])) {
      if (decision.action === "HOLD") continue;

      await logAiEvent(
        "trade_decision",
        decision.symbol,
        decision.reasoning,
        `${decision.action} ${decision.quantity} ${decision.symbol}`,
        decision.confidence,
        null
      );

      // Find quote price
      const q = quotes[`NSE:${decision.symbol}`];
      if (!q) continue;
      const price = q.last_price;
      const value = price * decision.quantity;

      // Record trade intent
      const [trade] = await db.insert(tradesTable).values({
        symbol: decision.symbol,
        tradingSymbol: `${decision.symbol}`,
        action: decision.action.toLowerCase(),
        quantity: decision.quantity,
        price: String(price),
        value: String(value),
        aiReasoning: decision.reasoning,
        confidence: String(decision.confidence),
        status: "pending",
      }).returning();

      // Execute via Zerodha
      try {
        const orderId = await placeOrder({
          tradingsymbol: decision.symbol,
          exchange: "NSE",
          transaction_type: decision.action === "BUY" ? "BUY" : "SELL",
          quantity: decision.quantity,
          order_type: "MARKET",
          product: "MIS",
        });

        await db.update(tradesTable).set({
          status: "executed",
          orderId,
          executedAt: new Date(),
        }).where(eq(tradesTable.id, trade.id));

        state.tradesCount++;
        state.lastAction = `${decision.action} ${decision.quantity} ${decision.symbol} @ ₹${price.toFixed(2)}`;

        await logAiEvent(
          "trade_decision",
          decision.symbol,
          `Trade executed: ${decision.action} ${decision.quantity} ${decision.symbol} @ ₹${price.toFixed(2)}. Order ID: ${orderId}`,
          `Order ${orderId} placed`,
          decision.confidence,
          "executed"
        );

        logger.info({ symbol: decision.symbol, action: decision.action, orderId }, "Trade executed");
      } catch (e) {
        await db.update(tradesTable).set({ status: "failed" }).where(eq(tradesTable.id, trade.id));
        await logAiEvent(
          "error",
          decision.symbol,
          `Trade failed: ${String(e)}`,
          null,
          null,
          "failed"
        );
        logger.error({ err: e, symbol: decision.symbol }, "Trade execution failed");
      }
    }

    state.lastAction = `Scan complete — ${state.tradesCount} total trades today`;
  } catch (e) {
    logger.error({ err: e }, "Scan cycle error");
    await logAiEvent("error", null, `Scan cycle error: ${String(e)}`, null, null, null);
  }
}
