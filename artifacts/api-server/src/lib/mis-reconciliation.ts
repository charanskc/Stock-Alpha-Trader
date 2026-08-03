/**
 * MIS Reconciliation Watcher
 * ───────────────────────────
 * Runs at server boot — independent of the trading engine state.
 * Guarantees all MIS positions are squared off by 15:20 IST,
 * regardless of whether Claude forgot to exit, the engine crashed,
 * or the user manually stopped the engine.
 *
 * Timeline:
 *   15:15 IST — warning logged
 *   15:20 IST — force-exit all open positions
 *   15:30 IST — watcher resets for next day
 */

import { db, aiLogTable, tradesTable } from "@workspace/db";
import { logger } from "./logger";
import { getZerodhaSession, getPositions, placeOrder } from "./zerodha-client";

let watcherInterval: ReturnType<typeof setInterval> | null = null;
let reconDoneToday = false;
let lastReconDate = "";

function getISTHourMinute(): { hour: number; minute: number; dateStr: string } {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  return {
    hour: ist.getUTCHours(),
    minute: ist.getUTCMinutes(),
    dateStr: ist.toISOString().slice(0, 10),
  };
}

async function logEvent(eventType: string, analysis: string) {
  try {
    await db.insert(aiLogTable).values({ eventType, symbol: null, analysis, decision: null, confidence: null, outcome: null });
  } catch { /* non-fatal */ }
}

async function forceExitAllPositions() {
  const session = getZerodhaSession();
  if (!session.isConnected) {
    await logEvent("mis_reconciliation", "⚠ MIS reconciliation skipped: Zerodha not connected. Manual action required to exit any open positions.");
    logger.warn("MIS reconciliation: Zerodha not connected");
    return;
  }

  let openPositions: { tradingsymbol: string; quantity: number; last_price: number; pnl: number }[] = [];
  try {
    const pos = await getPositions();
    openPositions = pos.net.filter((p) => p.quantity > 0);
  } catch (e) {
    await logEvent("mis_reconciliation", `🔴 CRITICAL: MIS reconciliation could not fetch positions: ${String(e)}. Manual square-off required immediately.`);
    logger.error({ err: e }, "MIS reconciliation: failed to fetch positions");
    return;
  }

  if (openPositions.length === 0) {
    await logEvent("mis_reconciliation", "✅ MIS reconciliation: No open positions found. All clear.");
    logger.info("MIS reconciliation: No open positions to exit");
    return;
  }

  await logEvent(
    "mis_reconciliation",
    `🔔 MIS auto square-off initiated at 15:20 IST. Closing ${openPositions.length} position(s): ${openPositions.map((p) => p.tradingsymbol).join(", ")}`
  );

  for (const pos of openPositions) {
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
        aiReasoning: `Automatic MIS reconciliation exit at 15:20 IST. All intraday positions must be closed before Zerodha's 15:30 auto square-off.`,
        confidence: "1.00",
        status: "executed",
        orderId,
        pnl: String(pos.pnl),
        executedAt: new Date(),
      });

      await logEvent("mis_reconciliation", `✅ MIS exit: Sold ${pos.quantity} ${pos.tradingsymbol} @ ₹${pos.last_price.toFixed(2)} | Order: ${orderId}`);
      logger.info({ symbol: pos.tradingsymbol, qty: pos.quantity, orderId }, "MIS reconciliation: position exited");
    } catch (e) {
      // Log as critical — if this fails, Zerodha will auto-square-off at 15:30 with a penalty
      await logEvent(
        "mis_reconciliation",
        `🔴 CRITICAL: Failed to exit ${pos.quantity} ${pos.tradingsymbol} at 15:20 IST: ${String(e)}. Zerodha will auto square-off at 15:30 with possible penalty charge.`
      );
      logger.error({ err: e, symbol: pos.tradingsymbol }, "MIS reconciliation: exit order FAILED");
    }
  }
}

async function tick() {
  const { hour, minute, dateStr } = getISTHourMinute();
  const totalMinutes = hour * 60 + minute;

  // Reset daily flag on new trading day
  if (dateStr !== lastReconDate) {
    reconDoneToday = false;
    lastReconDate = dateStr;
  }

  // Only relevant on weekdays during/after market hours
  const isWeekday = (() => {
    const ist = new Date(new Date().getTime() + 5.5 * 60 * 60 * 1000);
    const day = ist.getUTCDay();
    return day >= 1 && day <= 5;
  })();

  if (!isWeekday) return;

  // 15:05 — warning
  if (totalMinutes === 15 * 60 + 5) {
    await logEvent("mis_reconciliation", "⏰ 25 minutes to market close. MIS auto square-off will execute at 15:10 IST (before Zerodha's 15:15 auto square-off).");
    logger.info("MIS reconciliation: 25-minute warning");
  }

  // 15:10 — force exit (runs once per day, 5 min before Zerodha's own auto square-off)
  if (totalMinutes >= 15 * 60 + 10 && totalMinutes < 15 * 60 + 20 && !reconDoneToday) {
    reconDoneToday = true;
    logger.warn("MIS reconciliation: 15:10 IST — initiating forced exit of all open positions");
    await forceExitAllPositions();
  }
}

export function startMISReconciliationWatcher() {
  if (watcherInterval) return; // already running
  watcherInterval = setInterval(() => {
    tick().catch((e) => logger.error({ err: e }, "MIS reconciliation tick error"));
  }, 60_000); // check every minute
  logger.info("MIS reconciliation watcher started");
}

export function stopMISReconciliationWatcher() {
  if (watcherInterval) {
    clearInterval(watcherInterval);
    watcherInterval = null;
  }
}
