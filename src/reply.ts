import type { RadioConfig } from "./config.ts";
import { EN } from "./messages.ts";
import { speechLeavesHouse, type SpeechHop } from "./privacy-gate.ts";
import { completeChat } from "./provider.ts";
import { textContainsSecret } from "./secrets.ts";
import { speechForTurn } from "./speech.ts";
import { secretValues } from "./worker-env.ts";

const DEFAULT_CHAT_MODEL = "llama3.2";

export type ReplyGate = {
  speech?: SpeechHop;
  protectedText?: readonly string[];
};

type Spoken = {
  text: string;
  calledModel: boolean;
  usedTokens: number;
};

export async function replyTo(
  command: string,
  config: RadioConfig,
  usedTokens: number,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  gate: ReplyGate = {},
  signal?: AbortSignal,
): Promise<Spoken> {
  const speech = speechForTurn(env, gate.speech);
  if (!speech.ok) return { text: speech.text, calledModel: false, usedTokens };
  if (speechLeavesHouse(speech.hop)) return { text: EN.speechRemote, calledModel: false, usedTokens };
  const protectedText = [...secretValues(env), ...(gate.protectedText ?? [])];
  if (textContainsSecret(command, protectedText)) return { text: EN.failed, calledModel: false, usedTokens };
  const result = await completeChat({
    apiKey: env.RADIO_DAYS_API_KEY ?? "",
    baseUrl: env.RADIO_DAYS_PROVIDER_BASE_URL ?? "",
    model: selectedChatModel(env),
    providerId: env.RADIO_DAYS_PROVIDER_ID ?? config.providerId,
    userText: command,
    tokenCap: config.tokenCap,
    usedTokens,
    fetchImpl,
    signal,
  });
  return { text: result.text, calledModel: result.calledModel, usedTokens: result.usedTokens };
}

function selectedChatModel(env: NodeJS.ProcessEnv): string {
  const named = (env.RADIO_DAYS_MODEL ?? "").trim();
  return named.length === 0 ? DEFAULT_CHAT_MODEL : named;
}

export function houseCompleter(
  config: RadioConfig,
  env: NodeJS.ProcessEnv,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
): (command: string, usedTokens: number) => Promise<Spoken> {
  return (command, usedTokens) => replyTo(command, config, usedTokens, env, fetchImpl);
}
