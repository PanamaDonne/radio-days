import { LISTEN_TIMEOUT_MS } from "../listen.ts";
import { patternQuestion } from "../messages.ts";
import type { TasteProfile, TasteStatement } from "./taste.ts";

export const PATTERN_ANSWER_TIMEOUT_MS = LISTEN_TIMEOUT_MS;

export type PatternAskResult =
  | { outcome: "saved"; statement: TasteStatement }
  | { outcome: "unsaved"; reason: "blocked" | "duplicate" | "invalid" | "declined" | "silent" };

type AskableProposal = Extract<Awaited<ReturnType<TasteProfile["considerProposal"]>>, { decision: "ask" }>;

export async function preparePatternAsk(input: {
  proposal: unknown;
  profile: TasteProfile;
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
