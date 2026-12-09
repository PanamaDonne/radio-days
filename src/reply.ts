import type { RadioConfig } from "./config.ts";
import {
  answerCalendar,
  calendarConnectionForHouse,
  interpretCalendar,
  openCalendarSession,
  releasePendingCalendar,
  type CalendarConnection,
  type CalendarSession,
} from "./calendar.ts";
import { answerEmail, interpretEmail, openEmailSession, releasePendingMail, type EmailSession } from "./email.ts";
import { householdExtras } from "./household.ts";
import { EN } from "./messages.ts";
import { answerWithMemory, interpretMemoryCommand, type MemorySession } from "./memory/voice.ts";
import type { MusicLog } from "./music/log.ts";
import { guardSpokenTurn, speechLeavesHouse, type SpeechHop } from "./privacy-gate.ts";
import { completeChat } from "./provider.ts";
import { speechForTurn } from "./speech.ts";
import { answerStation, type StationLookup } from "./station.ts";
import { V1_TOOLS } from "./tool-choice.ts";
import { answerWebSearch, openSearchSession, type SearchSession } from "./web-search.ts";

export type ReplyGate = {
  enabledTools?: readonly string[];
  speech?: SpeechHop;
  searchQuery?: (utterance: string, memories: readonly string[]) => string;
  email?: EmailSession;
  calendar?: CalendarSession;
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
  const calendarCommand = interpretCalendar(command, gate.calendar?.pending ?? null);
  const mail = interpretEmail(command, gate.email?.pending ?? null);
  if (calendarCommand.type === "read" || calendarCommand.type === "propose" || calendarCommand.type === "confirm") {
    if (gate.email !== undefined) releasePendingMail(gate.email);
    const calendar = gate.calendar ?? openCalendarSession(env, fetchImpl);
    return answerCalendar({ command: calendarCommand, usedTokens, session: calendar });
  }
  if (mail.type === "read" || mail.type === "propose" || mail.type === "confirm") {
    if (gate.calendar !== undefined) releasePendingCalendar(gate.calendar);
    const email = gate.email ?? openEmailSession(env, fetchImpl);
    return answerEmail({ command: mail, usedTokens, session: email });
  }
  if (calendarCommand.type === "deny") {
    if (gate.email !== undefined) releasePendingMail(gate.email);
    const calendar = gate.calendar ?? openCalendarSession(env, fetchImpl);
    return answerCalendar({ command: calendarCommand, usedTokens, session: calendar });
  }
  if (mail.type === "deny") {
    if (gate.calendar !== undefined) releasePendingCalendar(gate.calendar);
    const email = gate.email ?? openEmailSession(env, fetchImpl);
    return answerEmail({ command: mail, usedTokens, session: email });
  }
  if (gate.email !== undefined) releasePendingMail(gate.email);
  if (gate.calendar !== undefined) releasePendingCalendar(gate.calendar);
  if (memory !== null && interpretMemoryCommand(command, memory.pendingHabit).type !== "chat") {
    return answerWithMemory({
      command,
      usedTokens,
      session: memory,
      reply: (line, facts) => complete(line, config, usedTokens, env, fetchImpl, facts),
    });
  }
  const enabled = gate.enabledTools ?? V1_TOOLS;
  const guarded = await guardSpokenTurn({
    command,
    enabledTools: gate.enabledTools,
    speech: speech.hop,
    searchQuery: gate.searchQuery,
    loadHousehold: async () => (memory === null ? [] : memory.store.list()),
  });
  if (!guarded.ok) return { text: guarded.text, calledModel: false, usedTokens };
  if (guarded.tool === "radio") {
    if (!enabled.some((tool) => tool === "web-search")) {
      return { text: EN.webSearchFailed, calledModel: false, usedTokens };
    }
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
  if (guarded.tool === "web-search") {
    const stored = memory === null ? [] : await memory.store.list();
    const protectedText = [...stored.map((item) => item.text), ...(gate.protectedText ?? [])];
    const search = gate.search ?? openSearchSession(env, fetchImpl);
    return answerWebSearch({ utterance: command, protectedText, session: search, usedTokens });
  }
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
  connection: CalendarConnection | null = null,
  extra: HouseExtras | (() => HouseExtras) = {},
  lookupHost?: StationLookup,
  musicLog: MusicLog | null = null,
): (command: string, usedTokens: number) => Promise<Spoken> {
  const email = openEmailSession(env, fetchImpl);
  const calendar = openCalendarSession(env, fetchImpl, { connection });
  const search = openSearchSession(env, fetchImpl);
  return (command, usedTokens) => {
    const gate = typeof extra === "function" ? extra() : extra;
    return replyTo(command, config, usedTokens, env, fetchImpl, memory, {
      email,
      calendar,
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
  return serverComplete(
    config,
    env,
    memory,
    fetchImpl,
    calendarConnectionForHouse(dataDir, env),
    () => householdExtras(dataDir, env),
    lookupHost,
    musicLog,
  );
}

async function complete(
  command: string,
  config: RadioConfig,
  usedTokens: number,
  env: NodeJS.ProcessEnv,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  recalledFacts: readonly string[],
): Promise<Spoken> {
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
