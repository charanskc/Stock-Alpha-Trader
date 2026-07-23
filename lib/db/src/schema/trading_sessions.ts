import { pgTable, serial, text, integer, numeric, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const tradingSessionsTable = pgTable("trading_sessions", {
  id: serial("id").primaryKey(),
  status: text("status").notNull().default("running"), // 'running' | 'stopped' | 'completed'
  startCapital: numeric("start_capital", { precision: 14, scale: 2 }).notNull(),
  endCapital: numeric("end_capital", { precision: 14, scale: 2 }),
  totalPnl: numeric("total_pnl", { precision: 14, scale: 2 }),
  tradesCount: integer("trades_count").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
});

export const insertTradingSessionSchema = createInsertSchema(tradingSessionsTable).omit({ id: true, startedAt: true });
export type InsertTradingSession = z.infer<typeof insertTradingSessionSchema>;
export type TradingSession = typeof tradingSessionsTable.$inferSelect;
