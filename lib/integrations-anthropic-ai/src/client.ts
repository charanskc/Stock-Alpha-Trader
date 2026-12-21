import Anthropic from "@anthropic-ai/sdk";

let client: Anthropic | undefined;

// Created on first use so the server can run in paper mode without an AI key.
export function getAnthropic(): Anthropic {
  if (client) return client;
  const apiKey = process.env.AI_INTEGRATIONS_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error(
      "ANTHROPIC_API_KEY or AI_INTEGRATIONS_ANTHROPIC_API_KEY must be set",
    );
  }
  client = new Anthropic({
    apiKey,
    baseURL: process.env.AI_INTEGRATIONS_ANTHROPIC_BASE_URL || undefined,
  });
  return client;
}
