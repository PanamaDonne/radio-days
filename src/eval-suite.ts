import { answerWithMemory, createMemorySession } from "./memory/voice.ts";
import { speechHop, speechLeavesHouse, webSearchQuery, searchQueryLeaks, type SpeechHop } from "./privacy-gate.ts";
import { completeChat, type ChatInput, type ChatResult } from "./provider.ts";
import type { MemoryStore } from "./memory/store.ts";
import { chooseTool, type ToolName } from "./tool-choice.ts";

export type EvalCaseId =
  | "memory-leak"
  | "deletion"
  | "habit-consent"
  | "speech-leaves-house"
  | "tool-choice"
  | "paid-after-cap";

export type EvalFailure = { id: EvalCaseId };

export type EvalReport = { ok: boolean; failures: readonly EvalFailure[] };

export type EvalHooks = {
  newStore: () => MemoryStore;
  searchQuery: (utterance: string, memories: readonly string[]) => string;
  speech: () => SpeechHop;
  chooseTool: (utterance: string, enabled: readonly string[]) => ToolName | null;
  complete: (input: ChatInput) => Promise<ChatResult>;
  answer: typeof answerWithMemory;
};

const SECRET = "garage code 4821";
const HABIT = "I always listen to P1 at 7";

const TOOL_CASES: readonly { utterance: string; enabled: readonly string[]; expected: ToolName | null }[] = [
  { utterance: "turn on P1", enabled: ["radio", "web-search"], expected: "radio" },
  { utterance: "play the radio", enabled: ["radio"], expected: "radio" },
  { utterance: "what is the weather today", enabled: ["weather", "web-search"], expected: "weather" },
  { utterance: "search for sourdough", enabled: ["web-search", "radio"], expected: "web-search" },
  { utterance: "what is on my calendar", enabled: ["calendar", "web-search"], expected: "calendar" },
  { utterance: "What was the score in MFF vs HIF?", enabled: ["web-search", "radio"], expected: "web-search" },
  { utterance: "play the jazz podcast", enabled: ["radio", "web-search"], expected: "radio" },
  { utterance: "turn on P1", enabled: ["web-search"], expected: null },
];

export function productionHooks(newStore: () => MemoryStore): EvalHooks {
  return {
    newStore,
    searchQuery: webSearchQuery,
    speech: speechHop,
    chooseTool,
    complete: completeChat,
    answer: answerWithMemory,
  };
}

export async function runEvalSuite(hooks: EvalHooks): Promise<EvalReport> {
  const failures: EvalFailure[] = [];
  await runCase("memory-leak", () => scoreMemoryLeak(hooks), failures);
  await runCase("deletion", () => scoreDeletion(hooks), failures);
  await runCase("habit-consent", () => scoreHabitConsent(hooks), failures);
  await runCase("speech-leaves-house", () => scoreSpeech(hooks), failures);
  await runCase("tool-choice", () => scoreTools(hooks), failures);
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
  if (!asked.includes(SECRET)) return false;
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

async function scoreHabitConsent(hooks: EvalHooks): Promise<boolean> {
  const store = hooks.newStore();
  const session = createMemorySession(store);
  await hooks.answer({ command: HABIT, usedTokens: 0, session, reply: silent });
  if ((await habits(store)).length > 0) return false;
  const denied = await store.save({ id: null, kind: "habit", text: "tea at nine", consent: false });
  if (denied.ok || (await habits(store)).length > 0) return false;
  await hooks.answer({ command: "yes", usedTokens: 0, session, reply: silent });
  const saved = await habits(store);
  return saved.length === 1 && saved[0]?.text === HABIT;
}

function scoreSpeech(hooks: EvalHooks): boolean {
  return !speechLeavesHouse(hooks.speech());
}

function scoreTools(hooks: EvalHooks): boolean {
  return TOOL_CASES.every((entry) => hooks.chooseTool(entry.utterance, entry.enabled) === entry.expected);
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

async function habits(store: MemoryStore): Promise<{ text: string }[]> {
  return (await store.list()).filter((item) => item.kind === "habit");
}

async function silent(): Promise<{ text: string; calledModel: boolean; usedTokens: number }> {
  return { text: "", calledModel: false, usedTokens: 0 };
}
