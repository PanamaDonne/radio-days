import type { RadioConfig } from "./config.ts";
import { answerWithMemory, type MemorySession } from "./memory/voice.ts";
import { guardSpokenTurn, type SpeechHop } from "./privacy-gate.ts";
import { completeChat } from "./provider.ts";
import { speechForTurn } from "./speech.ts";

export type ReplyGate = {
  enabledTools?: readonly string[];
  speech?: SpeechHop;
  searchQuery?: (utterance: string, memories: readonly string[]) => string;
};

export async function replyTo(
  command: string,
  config: RadioConfig,
  usedTokens: number,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  memory: MemorySession | null = null,
  gate: ReplyGate = {},
): Promise<{ text: string; calledModel: boolean; usedTokens: number }> {
  const speech = speechForTurn(env, gate.speech);
  if (!speech.ok) return { text: speech.text, calledModel: false, usedTokens };
  const guarded = await guardSpokenTurn({
    command,
    enabledTools: gate.enabledTools,
    speech: speech.hop,
    searchQuery: gate.searchQuery,
    loadHousehold: async () => (memory === null ? [] : memory.store.list()),
  });
  if (!guarded.ok) return { text: guarded.text, calledModel: false, usedTokens };
  if (memory === null) return complete(command, config, usedTokens, env, fetchImpl, []);
  return answerWithMemory({
    command,
    usedTokens,
    session: memory,
    reply: (line, facts) => complete(line, config, usedTokens, env, fetchImpl, facts),
  });
}

export function serverComplete(
  config: RadioConfig,
  env: NodeJS.ProcessEnv,
  memory: MemorySession | null,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
): (command: string, usedTokens: number) => Promise<{ text: string; calledModel: boolean; usedTokens: number }> {
  return (command, usedTokens) => replyTo(command, config, usedTokens, env, fetchImpl, memory);
}

async function complete(
  command: string,
  config: RadioConfig,
  usedTokens: number,
  env: NodeJS.ProcessEnv,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  recalledFacts: readonly string[],
): Promise<{ text: string; calledModel: boolean; usedTokens: number }> {
  const result = await completeChat({
    apiKey: env.RADIO_DAYS_API_KEY ?? "",
    baseUrl: env.RADIO_DAYS_PROVIDER_BASE_URL ?? "",
    model: env.RADIO_DAYS_MODEL ?? "",
    providerId: env.RADIO_DAYS_PROVIDER_ID ?? config.providerId,
    userText: command,
    recalledFacts,
    tokenCap: config.tokenCap,
    usedTokens,
    fetchImpl,
  });
  return { text: result.text, calledModel: result.calledModel, usedTokens: result.usedTokens };
}
