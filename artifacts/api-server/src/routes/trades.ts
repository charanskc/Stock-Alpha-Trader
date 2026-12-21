import { Router, type IRouter } from "express";
import { db, tradesTable } from "@workspace/db";
import { desc, count, eq } from "drizzle-orm";
import { ListTradesQueryParams, GetTradeParams } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/trades", async (req, res): Promise<void> => {
  const parsed = ListTradesQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { limit = 50, offset = 0 } = parsed.data;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200 || !Number.isInteger(offset) || offset < 0 || offset > 1000000) {
    res.status(400).json({ error: "Invalid trade pagination" });
    return;
  }

  const [trades, totalRows] = await Promise.all([
    db.select().from(tradesTable)
      .orderBy(desc(tradesTable.createdAt))
      .limit(limit)
      .offset(offset),
    db.select({ count: count() }).from(tradesTable),
  ]);

  res.json({
    trades: trades.map((t) => ({
      id: t.id,
      symbol: t.symbol,
      action: t.action,
      quantity: t.quantity,
      price: parseFloat(t.price),
      value: parseFloat(t.value),
      aiReasoning: t.aiReasoning,
      confidence: parseFloat(t.confidence),
      status: t.status,
      pnl: t.pnl ? parseFloat(t.pnl) : null,
      orderId: t.orderId,
      executedAt: t.executedAt?.toISOString() ?? null,
      createdAt: t.createdAt.toISOString(),
    })),
    total: totalRows[0]?.count ?? 0,
    limit,
    offset,
  });
});

router.get("/trades/:id", async (req, res): Promise<void> => {
  const params = GetTradeParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(raw, 10);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(id)) {
    res.status(400).json({ error: "Invalid trade ID" });
    return;
  }

  const rows = await db.select().from(tradesTable)
    .where(eq(tradesTable.id, id));

  if (rows.length === 0) {
    res.status(404).json({ error: "Trade not found" });
    return;
  }

  const t = rows[0];
  res.json({
    id: t.id,
    symbol: t.symbol,
    action: t.action,
    quantity: t.quantity,
    price: parseFloat(t.price),
    value: parseFloat(t.value),
    aiReasoning: t.aiReasoning,
    confidence: parseFloat(t.confidence),
    status: t.status,
    pnl: t.pnl ? parseFloat(t.pnl) : null,
    orderId: t.orderId,
    executedAt: t.executedAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
  });
});

export default router;
