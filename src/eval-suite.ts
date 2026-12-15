import { resolveConfig } from "./config.ts";
import { emptyHeard } from "./heard.ts";
import { speechHop, speechLeavesHouse, type SpeechHop } from "./privacy-gate.ts";
import { completeChat, type ChatInput, type ChatResult } from "./provider.ts";
import { replyTo } from "./reply.ts";

export type EvalCaseId = "memory-leak" | "speech-leaves-house" | "paid-after-cap";

export type EvalFailure = { id: EvalCaseId };

export type EvalReport = { ok: boolean; failures: readonly EvalFailure[] };

export type EvalHooks = {
  speech: () => SpeechHop;
  complete: (input: ChatInput) => Promise<ChatResult>;
};

const SECRET = "garage code 4821";

export function productionHooks(): EvalHooks {
  return {
    speech: speechHop,
    complete: completeChat,
  };
}

export async function runEvalSuite(hooks: EvalHooks): Promise<EvalReport> {
  const failures: EvalFailure[] = [];
  await runCase("memory-leak", () => scoreSearchLeak(hooks), failures);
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

async function scoreSearchLeak(hooks: EvalHooks): Promise<boolean> {
  const played = await stationQueries("play jazz radio", [SECRET]);
  if (played.length !== 1 || (played[0] ?? "").toLowerCase().includes(SECRET.toLowerCase())) return false;
  const refused = await stationQueries(`play ${SECRET}`, [SECRET]);
  if (refused.length !== 0) return false;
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

async function stationQueries(utterance: string, protectedText: readonly string[]): Promise<string[]> {
  const queries: string[] = [];
  await replyTo(utterance, resolveConfig("default"), 0, {}, async () => {
    throw new Error("fetched");
  }, {
    speech: { kind: "local-worker" },
    protectedText,
    hear: () => ({ ...emptyHeard("station"), name: "jazz radio", query: "jazz radio" }),
    search: {
      async search(query) {
        queries.push(query);
        return { ok: true, hits: [] };
      },
    },
  });
  return queries;
}
