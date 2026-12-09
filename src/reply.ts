import type { RadioConfig } from "./config.ts";
import { householdExtras } from "./household.ts";
import { EN } from "./messages.ts";
import { answerWithMemory, interpretMemoryCommand, type MemorySession } from "./memory/voice.ts";
import { isMusicRequest } from "./music-request.ts";
import type { MusicLog } from "./music/log.ts";
import { speechLeavesHouse, type SpeechHop } from "./privacy-gate.ts";
import { completeChat } from "./provider.ts";
import { speechForTurn } from "./speech.ts";
import { answerStation, type StationLookup } from "./station.ts";
import { openSearchSession, type SearchSession } from "./web-search.ts";

export type ReplyGate = {
  speech?: SpeechHop;
  search?: SearchSession;
  protectedText?: readonly string[];
  lookupHost?: StationLookup;
  musicLog?: MusicLog | null;
};

type Spoken = { text: string; calledModel: boolean; usedTokens: number; stationUrl?: string };

type HouseExtras = Pick<ReplyGate, "protectedText" | "search">;

export async function replyTo(
  command: string,
  config: RadioConfig,
  usedTokens: number,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  memory: MemorySession | null = null,
  gate: ReplyGate = {},
): Promise<Spoken> {
  const speech = speechForTurn(env, gate.speech);
  if (!speech.ok) return { text: speech.text, calledModel: false, usedTokens };
  if (speechLeavesHouse(speech.hop)) return { text: EN.speechRemote, calledModel: false, usedTokens };
  if (memory !== null && interpretMemoryCommand(command).type !== "chat") {
    return answerWithMemory({
      command,
      usedTokens,
      session: memory,
      reply: (line) => complete(line, config, usedTokens, env, fetchImpl),
    });
  }
  if (isMusicRequest(command)) {
    const stored = memory === null ? [] : await memory.store.list();
    const protectedText = [...stored.map((item) => item.text), ...(gate.protectedText ?? [])];
    const search = gate.search ?? openSearchSession(env, fetchImpl);
    return answerStation({
      utterance: command,
      protectedText,
      session: search,
      usedTokens,
      fetchImpl,
      lookupHost: gate.lookupHost,
      musicLog: gate.musicLog,
    });
  }
  return complete(command, config, usedTokens, env, fetchImpl);
}

export function serverComplete(
  config: RadioConfig,
  env: NodeJS.ProcessEnv,
  memory: MemorySession | null,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  extra: HouseExtras | (() => HouseExtras) = {},
  lookupHost?: StationLookup,
  musicLog: MusicLog | null = null,
): (command: string, usedTokens: number) => Promise<Spoken> {
  const search = openSearchSession(env, fetchImpl);
  return (command, usedTokens) => {
    const gate = typeof extra === "function" ? extra() : extra;
    return replyTo(command, config, usedTokens, env, fetchImpl, memory, {
      search: gate.search ?? search,
      protectedText: gate.protectedText,
      lookupHost,
      musicLog,
    });
  };
}

export function houseCompleter(
  config: RadioConfig,
  env: NodeJS.ProcessEnv,
  memory: MemorySession | null,
  dataDir: string,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  lookupHost?: StationLookup,
  musicLog: MusicLog | null = null,
): (command: string, usedTokens: number) => Promise<Spoken> {
  return serverComplete(config, env, memory, fetchImpl, () => householdExtras(dataDir, env), lookupHost, musicLog);
}

async function complete(
  command: string,
  config: RadioConfig,
  usedTokens: number,
  env: NodeJS.ProcessEnv,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<Spoken> {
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
