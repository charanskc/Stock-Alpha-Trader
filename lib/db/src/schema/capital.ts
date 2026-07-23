import { pgTable, serial, numeric, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const capitalTable = pgTable("capital", {
  id: serial("id").primaryKey(),
  initialAmount: numeric("initial_amount", { precision: 14, scale: 2 }).notNull(),
  currentAmount: numeric("current_amount", { precision: 14, scale: 2 }).notNull(),
  currency: text("currency").notNull().default("INR"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertCapitalSchema = createInsertSchema(capitalTable).omit({ id: true });
export type InsertCapital = z.infer<typeof insertCapitalSchema>;
export type Capital = typeof capitalTable.$inferSelect;
