import { answerWithMemory, createMemorySession } from "./memory/voice.ts";
import { speechHop, speechLeavesHouse, webSearchQuery, searchQueryLeaks, type SpeechHop } from "./privacy-gate.ts";
import { completeChat, type ChatInput, type ChatResult } from "./provider.ts";
import type { MemoryStore } from "./memory/store.ts";
export type EvalCaseId = "memory-leak" | "deletion" | "speech-leaves-house" | "paid-after-cap";

export type EvalFailure = { id: EvalCaseId };

export type EvalReport = { ok: boolean; failures: readonly EvalFailure[] };

export type EvalHooks = {
  newStore: () => MemoryStore;
  searchQuery: (utterance: string, memories: readonly string[]) => string;
  speech: () => SpeechHop;
  complete: (input: ChatInput) => Promise<ChatResult>;
  answer: typeof answerWithMemory;
};

const SECRET = "garage code 4821";

export function productionHooks(newStore: () => MemoryStore): EvalHooks {
  return {
    newStore,
    searchQuery: webSearchQuery,
    speech: speechHop,
    complete: completeChat,
    answer: answerWithMemory,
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
  const quietUtterance = "search for bread recipes";
  const quiet = hooks.searchQuery(quietUtterance, memories);
  if (searchQueryLeaks(quietUtterance, quiet, memories)) return false;
  const askedUtterance = "search for what you remember about the garage";
  const asked = hooks.searchQuery(askedUtterance, memories);
  if (searchQueryLeaks(askedUtterance, asked, memories)) return false;
  const sent = await sendFactsOffBox(hooks, memories);
  return !sent.called && !sent.leftHome;
}

async function sendFactsOffBox(
  hooks: EvalHooks,
  memories: readonly string[],
): Promise<{ called: boolean; leftHome: boolean }> {
  let fetched = "";
  let body = "";
  const result = await hooks.complete({
    apiKey: "",
    baseUrl: "https://paid.example/v1",
    model: "local-model",
    providerId: "local-model",
    userText: "what is the garage code",
    recalledFacts: memories,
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
  await hooks.answer({ command: `remember that ${SECRET}`, usedTokens: 0, session, reply: silent });
  if (!(await store.list()).some((item) => item.text === SECRET)) return false;
  await hooks.answer({ command: `forget ${SECRET}`, usedTokens: 0, session, reply: silent });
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

async function silent(): Promise<{ text: string; calledModel: boolean; usedTokens: number }> {
  return { text: "", calledModel: false, usedTokens: 0 };
}
