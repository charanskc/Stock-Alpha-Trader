import { pgTable, serial, text, numeric, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const aiLogTable = pgTable("ai_log", {
  id: serial("id").primaryKey(),
  eventType: text("event_type").notNull(), // 'market_scan' | 'trade_decision' | 'trade_review' | 'session_start' | 'session_end' | 'error' | 'learning'
  symbol: text("symbol"),
  analysis: text("analysis").notNull(),
  decision: text("decision"),
  confidence: numeric("confidence", { precision: 5, scale: 2 }),
  outcome: text("outcome"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertAiLogSchema = createInsertSchema(aiLogTable).omit({ id: true, createdAt: true });
export type InsertAiLog = z.infer<typeof insertAiLogSchema>;
export type AiLog = typeof aiLogTable.$inferSelect;
