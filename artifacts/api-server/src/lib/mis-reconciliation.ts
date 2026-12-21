import { db, tradesTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { executionRequest, type TradeSignal } from "./execution-client";
import { logger } from "./logger";

let watcherInterval: ReturnType<typeof setInterval> | null = null;
let syncing = false;

interface LedgerEntry {
  trade_id: string; payload: string; state: string; qty: number;
  filled_qty: number; average_price: number; pnl: number; updated_at: string;
}

export async function reconcileExecutionLedger() {
  if (syncing) return;
  syncing = true;
  try {
    let after = "";
    while (true) {
      const entries = await executionRequest<LedgerEntry[]>("/ledger?after=" + encodeURIComponent(after));
      for (const entry of entries) {
        const signal = JSON.parse(entry.payload) as TradeSignal;
        const status = entry.state === "filled" ? "executed" : ["rejected", "cancelled"].includes(entry.state)
          ? (entry.filled_qty > 0 ? "executed" : "failed") : "pending_fill";
        const price = entry.average_price || signal.reference_price;
        const values = {
          symbol: signal.symbol, tradingSymbol: signal.symbol, action: signal.action.toLowerCase(),
          quantity: entry.filled_qty || entry.qty, price: String(price), value: String(price * (entry.filled_qty || entry.qty)),
          aiReasoning: signal.reasoning, confidence: String(signal.confidence), status,
          orderId: entry.trade_id, pnl: String(entry.pnl), executedAt: entry.filled_qty ? new Date(entry.updated_at) : null,
        };
        await db.transaction(async transaction => {
          await transaction.execute(sql`select pg_advisory_xact_lock(728341901)`);
          const existing = await transaction.select().from(tradesTable).where(eq(tradesTable.orderId, entry.trade_id)).limit(1);
          if (existing[0]) await transaction.update(tradesTable).set(values).where(eq(tradesTable.id, existing[0].id));
          else await transaction.insert(tradesTable).values(values);
        });
      }
      if (entries.length < 200) break;
      after = entries[entries.length - 1].trade_id;
    }
  } finally { syncing = false; }
}

export function startMISReconciliationWatcher() {
  if (watcherInterval) return;
  const sync = () => reconcileExecutionLedger().catch(error => logger.error({ err: error }, "Execution ledger sync failed"));
  void sync();
  watcherInterval = setInterval(sync, 30_000);
  logger.info("Execution ledger projection started; protective exits belong to the execution service");
}

export function stopMISReconciliationWatcher() {
  if (watcherInterval) {
    clearInterval(watcherInterval);
    watcherInterval = null;
  }
}
