import { Router, type IRouter } from "express";
import { db, aiLogTable } from "@workspace/db";
import { desc } from "drizzle-orm";
import { GetAiLogQueryParams } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/ai-log", async (req, res): Promise<void> => {
  const parsed = GetAiLogQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { limit = 100, offset = 0 } = parsed.data;

  const entries = await db.select().from(aiLogTable)
    .orderBy(desc(aiLogTable.createdAt))
    .limit(limit)
    .offset(offset);

  res.json(entries.map((e) => ({
    id: e.id,
    eventType: e.eventType,
    symbol: e.symbol,
    analysis: e.analysis,
    decision: e.decision,
    confidence: e.confidence ? parseFloat(e.confidence) : null,
    outcome: e.outcome,
    createdAt: e.createdAt.toISOString(),
  })));
});

export default router;
