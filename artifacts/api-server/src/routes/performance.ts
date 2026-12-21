import { Router, type IRouter } from "express";
import { db, tradesTable, tradingSessionsTable, capitalTable } from "@workspace/db";
import { and, gte, lt } from "drizzle-orm";

const router: IRouter = Router();

router.get("/performance", async (_req, res): Promise<void> => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const [allTrades, todayTradesData, sessions, capitalRows] = await Promise.all([
    db.select().from(tradesTable),
    db.select().from(tradesTable).where(and(
      gte(tradesTable.createdAt, today),
      lt(tradesTable.createdAt, tomorrow)
    )),
    db.select().from(tradingSessionsTable).orderBy(tradingSessionsTable.id),
    db.select().from(capitalTable).limit(1),
  ]);

  const capital = parseFloat(capitalRows[0]?.currentAmount ?? "10000");

  const executedTrades = allTrades.filter((t) => t.status === "executed");
  const executedWithPnl = executedTrades.filter((t) => t.action === "sell" && t.pnl !== null);

  const winningTrades = executedWithPnl.filter((t) => parseFloat(t.pnl!) > 0).length;
  const losingTrades = executedWithPnl.filter((t) => parseFloat(t.pnl!) < 0).length;
  const totalPnl = executedWithPnl.reduce((s, t) => s + parseFloat(t.pnl!), 0);

  const todayExecuted = todayTradesData.filter((t) => t.status === "executed" && t.pnl !== null);
  const todayPnl = todayExecuted.reduce((s, t) => s + parseFloat(t.pnl!), 0);

  const bestTrade = executedWithPnl.length > 0
    ? Math.max(...executedWithPnl.map((t) => parseFloat(t.pnl!)))
    : null;
  const worstTrade = executedWithPnl.length > 0
    ? Math.min(...executedWithPnl.map((t) => parseFloat(t.pnl!)))
    : null;

  const winRate = executedWithPnl.length > 0
    ? (winningTrades / executedWithPnl.length) * 100
    : 0;

  const avgTradeReturn = executedWithPnl.length > 0
    ? totalPnl / executedWithPnl.length
    : 0;

  const totalPnlPercent = capital > 0 ? (totalPnl / capital) * 100 : 0;
  const todayPnlPercent = capital > 0 ? (todayPnl / capital) * 100 : 0;

  // Build per-session chart data
  const chartData = sessions.map((s, i) => ({
    session: i + 1,
    date: s.startedAt ? new Date(s.startedAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }) : `Session ${i + 1}`,
    pnl: s.totalPnl ? parseFloat(s.totalPnl) : 0,
    trades: s.tradesCount ?? 0,
  }));

  res.json({
    todayPnl,
    todayPnlPercent,
    totalPnl,
    totalPnlPercent,
    winRate,
    totalTrades: executedTrades.length,
    winningTrades,
    losingTrades,
    bestTrade,
    worstTrade,
    avgTradeReturn,
    sessionCount: sessions.length,
    capital,
    chartData,
  });
});

export default router;
