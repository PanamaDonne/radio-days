import type { RadioConfig } from "./config.ts";
import { completeChat } from "./provider.ts";

export async function replyTo(
  command: string,
  config: RadioConfig,
  usedTokens: number,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
): Promise<{ text: string; calledModel: boolean; usedTokens: number }> {
  const result = await completeChat({
    apiKey: env.RADIO_DAYS_API_KEY ?? "",
    baseUrl: env.RADIO_DAYS_PROVIDER_BASE_URL ?? "",
    model: env.RADIO_DAYS_MODEL ?? "",
    providerId: env.RADIO_DAYS_PROVIDER_ID ?? config.providerId,
    userText: command,
    tokenCap: config.tokenCap,
    usedTokens,
    fetchImpl,
  });
  return { text: result.text, calledModel: result.calledModel, usedTokens: result.usedTokens };
}
