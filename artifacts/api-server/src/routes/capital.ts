import { Router, type IRouter } from "express";
import { db, capitalTable } from "@workspace/db";
import { UpdateCapitalBody } from "@workspace/api-zod";
import { eq } from "drizzle-orm";

const router: IRouter = Router();

router.get("/capital", async (_req, res): Promise<void> => {
  const rows = await db.select().from(capitalTable).limit(1);
  if (rows.length === 0) {
    // Return defaults
    res.json({
      initialAmount: 0,
      currentAmount: 0,
      currency: "INR",
      updatedAt: new Date().toISOString(),
    });
    return;
  }
  const c = rows[0];
  res.json({
    initialAmount: parseFloat(c.initialAmount),
    currentAmount: parseFloat(c.currentAmount),
    currency: c.currency,
    updatedAt: c.updatedAt.toISOString(),
  });
});

router.post("/capital", async (req, res): Promise<void> => {
  const parsed = UpdateCapitalBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { amount } = parsed.data;
  if (!Number.isFinite(amount) || amount <= 0) {
    res.status(400).json({ error: "Capital must be finite and positive" });
    return;
  }
  const existing = await db.select().from(capitalTable).limit(1);

  let row;
  if (existing.length === 0) {
    [row] = await db.insert(capitalTable).values({
      initialAmount: String(amount),
      currentAmount: String(amount),
      currency: "INR",
    }).returning();
  } else {
    [row] = await db.update(capitalTable)
      .set({ initialAmount: String(amount), currentAmount: String(amount) })
      .where(eq(capitalTable.id, existing[0].id))
      .returning();
  }

  res.json({
    initialAmount: parseFloat(row.initialAmount),
    currentAmount: parseFloat(row.currentAmount),
    currency: row.currency,
    updatedAt: row.updatedAt.toISOString(),
  });
});

export default router;
