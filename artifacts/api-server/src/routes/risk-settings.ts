import { Router, type IRouter } from "express";
import { db, riskSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

const router: IRouter = Router();

async function getOrCreateDefaults() {
  const rows = await db.select().from(riskSettingsTable).limit(1);
  if (rows.length > 0) return rows[0];
  const [created] = await db.insert(riskSettingsTable).values({}).returning();
  return created;
}

router.get("/risk-settings", async (_req, res): Promise<void> => {
  const settings = await getOrCreateDefaults();
  res.json({
    stopLossPercent: parseFloat(settings.stopLossPercent),
    maxDailyLossPercent: parseFloat(settings.maxDailyLossPercent),
    maxPositionPercent: parseFloat(settings.maxPositionPercent),
    maxConcurrentPositions: parseInt(settings.maxConcurrentPositions),
    minConfidence: parseFloat(settings.minConfidence),
    takeProfitPercent: parseFloat(settings.takeProfitPercent),
    maxTradesPerDay: parseInt(settings.maxTradesPerDay),
  });
});

router.put("/risk-settings", async (req, res): Promise<void> => {
  const { stopLossPercent, maxDailyLossPercent, maxPositionPercent, maxConcurrentPositions, minConfidence, maxTradesPerDay, takeProfitPercent } = req.body ?? {};
  const bounds: Record<string, [number, number, boolean]> = {
    stopLossPercent: [0.01, 50, false], maxDailyLossPercent: [0.01, 50, false],
    maxPositionPercent: [0.01, 100, false], maxConcurrentPositions: [1, 100, true],
    minConfidence: [0, 1, false], maxTradesPerDay: [1, 999, true], takeProfitPercent: [0.01, 100, false],
  };
  if (!req.body || Object.entries(req.body).some(([key, value]) => {
    const bound = bounds[key];
    return !bound || typeof value !== "number" || !Number.isFinite(value) || value < bound[0] || value > bound[1] || (bound[2] && !Number.isInteger(value));
  })) {
    res.status(400).json({ error: "Invalid risk settings" });
    return;
  }

  const updates: Record<string, string> = {};
  if (stopLossPercent !== undefined) updates.stopLossPercent = String(stopLossPercent);
  if (maxDailyLossPercent !== undefined) updates.maxDailyLossPercent = String(maxDailyLossPercent);
  if (maxPositionPercent !== undefined) updates.maxPositionPercent = String(maxPositionPercent);
  if (maxConcurrentPositions !== undefined) updates.maxConcurrentPositions = String(maxConcurrentPositions);
  if (minConfidence !== undefined) updates.minConfidence = String(minConfidence);
  if (maxTradesPerDay !== undefined) updates.maxTradesPerDay = String(maxTradesPerDay);
  if (takeProfitPercent !== undefined) updates.takeProfitPercent = String(takeProfitPercent);

  const existing = await getOrCreateDefaults();
  const [updated] = await db
    .update(riskSettingsTable)
    .set(updates)
    .where(eq(riskSettingsTable.id, existing.id))
    .returning();

  res.json({
    stopLossPercent: parseFloat(updated.stopLossPercent),
    maxDailyLossPercent: parseFloat(updated.maxDailyLossPercent),
    maxPositionPercent: parseFloat(updated.maxPositionPercent),
    maxConcurrentPositions: parseInt(updated.maxConcurrentPositions),
    minConfidence: parseFloat(updated.minConfidence),
    takeProfitPercent: parseFloat(updated.takeProfitPercent),
    maxTradesPerDay: parseInt(updated.maxTradesPerDay),
  });
});

export default router;
