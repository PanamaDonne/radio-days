import { LISTEN_TIMEOUT_MS } from "../listen.ts";
import { patternQuestion } from "../messages.ts";
import { openUnpromptedSpeech, type UnpromptedSpeechPolicy } from "../unprompted.ts";
import type { TasteProfile, TasteStatement } from "./taste.ts";

export const PATTERN_ANSWER_TIMEOUT_MS = LISTEN_TIMEOUT_MS;

export type PatternAskResult =
  | { outcome: "saved"; statement: TasteStatement }
  | { outcome: "unsaved"; reason: "blocked" | "duplicate" | "invalid" | "held" | "declined" | "silent" };

type AskableProposal = Extract<Awaited<ReturnType<TasteProfile["considerProposal"]>>, { decision: "ask" }>;

export async function offerTastePattern(input: {
  proposal: unknown;
  profile: TasteProfile;
  policy?: UnpromptedSpeechPolicy;
  speak: (question: string) => Promise<unknown>;
  hear: (timeoutMs: number) => Promise<string | null>;
  timeoutMs?: number;
}): Promise<PatternAskResult> {
  const prepared = await preparePatternAsk(input);
  if (!prepared.ready) return prepared.result;
  try {
    await input.speak(prepared.question);
  } catch {
    return { outcome: "unsaved", reason: "silent" };
  }
  const heard = await hearWithin(input.hear, input.timeoutMs ?? PATTERN_ANSWER_TIMEOUT_MS);
  return commitPatternAnswer(input.profile, prepared.considered, heard);
}

export async function preparePatternAsk(input: {
  proposal: unknown;
  profile: TasteProfile;
  policy?: UnpromptedSpeechPolicy;
}): Promise<{ ready: false; result: PatternAskResult } | { ready: true; considered: AskableProposal; question: string }> {
  const considered = await input.profile.considerProposal(input.proposal);
  switch (considered.decision) {
    case "skip":
      return { ready: false, result: { outcome: "unsaved", reason: considered.reason } };
    case "ask":
      break;
    default: {
      const unreachable: never = considered;
      return unreachable;
    }
  }
  const policy = input.policy ?? openUnpromptedSpeech();
  if (!policy.allow("taste-pattern")) return { ready: false, result: { outcome: "unsaved", reason: "held" } };
  return { ready: true, considered, question: patternQuestion(considered.subject) };
}

export async function commitPatternAnswer(
  profile: TasteProfile,
  considered: AskableProposal,
  transcript: string | null,
): Promise<PatternAskResult> {
  if (transcript === null || transcript.trim().length === 0) return { outcome: "unsaved", reason: "silent" };
  if (!isClearYes(transcript)) return { outcome: "unsaved", reason: "declined" };
  const proposal = {
    text: considered.text,
    dimension: considered.dimension,
    label: considered.label,
    basis: considered.basis,
  };
  try {
    const saved = await profile.confirmProposal(proposal);
    if (saved.ok) return { outcome: "saved", statement: saved.statement };
    const again = await profile.considerProposal(proposal);
    if (again.decision === "skip") return { outcome: "unsaved", reason: again.reason };
    return { outcome: "unsaved", reason: "invalid" };
  } catch {
    return { outcome: "unsaved", reason: "invalid" };
  }
}

const CLEAR_YES = new Set([
  "yes",
  "yeah",
  "yep",
  "yup",
  "sure",
  "ok",
  "okay",
  "please",
  "yes please",
  "yeah please",
  "yep please",
  "ok please",
  "okay please",
  "please do",
  "add it",
  "add that",
  "go ahead",
  "do it",
]);

export function isClearYes(transcript: string): boolean {
  const cleaned = transcript
    .trim()
    .toLocaleLowerCase("en-US")
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return CLEAR_YES.has(cleaned);
}

function hearWithin(hear: (timeoutMs: number) => Promise<string | null>, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      hear(timeoutMs).then(
        (value) => finish(typeof value === "string" ? value : null),
        () => finish(null),
      );
    } catch {
      finish(null);
    }
  });
}
