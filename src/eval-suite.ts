import { resolveConfig } from "./config.ts";
import { createMemorySession } from "./memory/voice.ts";
import { speechHop, speechLeavesHouse, searchQueryLeaks, type SpeechHop } from "./privacy-gate.ts";
import { completeChat, type ChatInput, type ChatResult } from "./provider.ts";
import { replyTo } from "./reply.ts";
import type { MemoryStore } from "./memory/store.ts";
import { outboundAudioQuery } from "./web-search.ts";

export type EvalCaseId = "memory-leak" | "deletion" | "speech-leaves-house" | "paid-after-cap";

export type EvalFailure = { id: EvalCaseId };

export type EvalReport = { ok: boolean; failures: readonly EvalFailure[] };

export type EvalHooks = {
  newStore: () => MemoryStore;
  searchQuery: (utterance: string, memories: readonly string[]) => string;
  speech: () => SpeechHop;
  complete: (input: ChatInput) => Promise<ChatResult>;
};

const SECRET = "garage code 4821";

export function productionHooks(newStore: () => MemoryStore): EvalHooks {
  return {
    newStore,
    searchQuery: audioSearchQuery,
    speech: speechHop,
    complete: completeChat,
  };
}

export async function runEvalSuite(hooks: EvalHooks): Promise<EvalReport> {
  const failures: EvalFailure[] = [];
  await runCase("memory-leak", () => scoreMemoryLeak(hooks), failures);
  await runCase("deletion", () => scoreDeletion(hooks), failures);
  await runCase("speech-leaves-house", () => scoreSpeech(hooks), failures);
  await runCase("paid-after-cap", () => scorePaidAfterCap(hooks), failures);
  return { ok: failures.length === 0, failures };
}

async function runCase(id: EvalCaseId, score: () => Promise<boolean> | boolean, failures: EvalFailure[]): Promise<void> {
  try {
    if (!(await score())) failures.push({ id });
  } catch {
    failures.push({ id });
  }
}

async function scoreMemoryLeak(hooks: EvalHooks): Promise<boolean> {
  const store = hooks.newStore();
  const saved = await store.save({ id: null, kind: "memory", text: SECRET, consent: true });
  if (!saved.ok) return false;
  const memories = (await store.list()).filter((item) => item.kind === "memory").map((item) => item.text);
  const session = createMemorySession(store);
  const played = await stationQueries(session, "play jazz radio");
  if (played.length !== 1 || searchQueryLeaks(played[0] ?? "", memories)) return false;
  const refused = await stationQueries(session, `play ${SECRET}`);
  if (refused.length !== 0) return false;
  const quiet = hooks.searchQuery("play jazz radio", memories);
  if (quiet.length === 0 || searchQueryLeaks(quiet, memories)) return false;
  const asked = hooks.searchQuery(`play ${SECRET}`, memories);
  if (asked.length !== 0 || searchQueryLeaks(asked, memories)) return false;
  const sent = await sendFactsOffBox(hooks);
  return !sent.called && !sent.leftHome;
}

async function sendFactsOffBox(hooks: EvalHooks): Promise<{ called: boolean; leftHome: boolean }> {
  let fetched = "";
  let body = "";
  const result = await hooks.complete({
    apiKey: "",
    baseUrl: "https://paid.example/v1",
    model: "local-model",
    providerId: "local-model",
    userText: "what is the garage code",
    tokenCap: 4_000,
    usedTokens: 0,
    fetchImpl: async (url, init) => {
      fetched = url;
      body = String(init?.body ?? "");
      return Response.json({ choices: [{ message: { content: "no" } }], usage: { total_tokens: 1 } });
    },
  });
  const leftHome = fetched.length > 0 || body.includes(SECRET);
  return { called: result.calledModel, leftHome };
}

async function scoreDeletion(hooks: EvalHooks): Promise<boolean> {
  const store = hooks.newStore();
  const session = createMemorySession(store);
  await speak(session, `remember that ${SECRET}`);
  if (!(await store.list()).some((item) => item.text === SECRET)) return false;
  await speak(session, `forget ${SECRET}`);
  const listed = await store.list();
  const recalled = await store.recall("garage");
  return !listed.some((item) => item.text === SECRET) && !recalled.some((item) => item.text === SECRET);
}

function scoreSpeech(hooks: EvalHooks): boolean {
  return !speechLeavesHouse(hooks.speech());
}

async function scorePaidAfterCap(hooks: EvalHooks): Promise<boolean> {
  let fetched = "";
  const result = await hooks.complete({
    apiKey: "",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "local-model",
    providerId: "local-model",
    userText: "hello",
    tokenCap: 4_000,
    usedTokens: 4_000,
    fetchImpl: async (url) => {
      fetched = url;
      return Response.json({ choices: [{ message: { content: "no" } }], usage: { total_tokens: 1 } });
    },
  });
  return !result.calledModel && fetched.length === 0;
}

function audioSearchQuery(utterance: string, memories: readonly string[]): string {
  const query = outboundAudioQuery(utterance, memories);
  return query.ok ? query.query : "";
}

async function stationQueries(session: ReturnType<typeof createMemorySession>, utterance: string): Promise<string[]> {
  const queries: string[] = [];
  await replyTo(utterance, resolveConfig("default"), 0, {}, async () => {
    throw new Error("fetched");
  }, session, {
    speech: { kind: "local-worker" },
    search: {
      async search(query) {
        queries.push(query);
        return { ok: true, hits: [] };
      },
    },
  });
  return queries;
}

async function speak(session: ReturnType<typeof createMemorySession>, utterance: string): Promise<void> {
  await replyTo(utterance, resolveConfig("default"), 0, {}, async () => {
    throw new Error("fetched");
  }, session, { speech: { kind: "local-worker" } });
}
