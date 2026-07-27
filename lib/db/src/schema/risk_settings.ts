import { pgTable, serial, numeric, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const riskSettingsTable = pgTable("risk_settings", {
  id: serial("id").primaryKey(),
  // Auto-sell if a position drops more than this % from entry
  stopLossPercent: numeric("stop_loss_percent", { precision: 5, scale: 2 }).notNull().default("2.00"),
  // Stop the engine for the day if total P&L falls below this % of capital
  maxDailyLossPercent: numeric("max_daily_loss_percent", { precision: 5, scale: 2 }).notNull().default("3.00"),
  // Max % of total capital deployed in a single position
  maxPositionPercent: numeric("max_position_percent", { precision: 5, scale: 2 }).notNull().default("20.00"),
  // Max number of simultaneous open positions
  maxConcurrentPositions: numeric("max_concurrent_positions", { precision: 3, scale: 0 }).notNull().default("3"),
  // Minimum AI confidence score (0–1) required to execute a trade
  minConfidence: numeric("min_confidence", { precision: 3, scale: 2 }).notNull().default("0.65"),
  // Maximum number of trades (buy or sell) the engine may execute in a single trading day
  maxTradesPerDay: numeric("max_trades_per_day", { precision: 3, scale: 0 }).notNull().default("10"),
  // Auto-exit a position when it gains this % (take-profit)
  takeProfitPercent: numeric("take_profit_percent", { precision: 5, scale: 2 }).notNull().default("1.50"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertRiskSettingsSchema = createInsertSchema(riskSettingsTable).omit({ id: true });
export type InsertRiskSettings = z.infer<typeof insertRiskSettingsSchema>;
export type RiskSettings = typeof riskSettingsTable.$inferSelect;
