import { pgTable, serial, text, integer, numeric, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const tradesTable = pgTable("trades", {
  id: serial("id").primaryKey(),
  symbol: text("symbol").notNull(),
  tradingSymbol: text("trading_symbol").notNull(),
  action: text("action").notNull(), // 'buy' | 'sell'
  quantity: integer("quantity").notNull(),
  price: numeric("price", { precision: 12, scale: 2 }).notNull(),
  value: numeric("value", { precision: 14, scale: 2 }).notNull(),
  aiReasoning: text("ai_reasoning").notNull(),
  confidence: numeric("confidence", { precision: 5, scale: 2 }).notNull(),
  status: text("status").notNull().default("pending"), // 'pending' | 'executed' | 'failed' | 'cancelled'
  pnl: numeric("pnl", { precision: 14, scale: 2 }),
  orderId: text("order_id"),
  executedAt: timestamp("executed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertTradeSchema = createInsertSchema(tradesTable).omit({ id: true, createdAt: true });
export type InsertTrade = z.infer<typeof insertTradeSchema>;
export type Trade = typeof tradesTable.$inferSelect;
