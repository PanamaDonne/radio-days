import type { RadioConfig } from "./config.ts";
import { EN } from "./messages.ts";
import { replyTo } from "./reply.ts";
import { textContainsSecret } from "./secrets.ts";
import type { Reply } from "./turn.ts";
import { secretValues } from "./worker-env.ts";

export type AnswerPath = "local" | "bot";

const BOT_PATTERN =
  /\b(calendar|kalender|schedule|appointment|meeting|möte|email|e-mail|e-post|epost|inbox|inkorg|mejl|mail|github|linear|slack|notion|påminnelse|reminder|nyheter|news)\b/iu;

const TIME_QUESTIONS = new Set([
  "what time is it",
  "what's the time",
  "what is the time",
  "what time is it now",
  "vad är klockan",
  "vad är klockan nu",
  "hur mycket är klockan",
]);
const DATE_QUESTIONS = new Set([
  "what day is it",
  "what day is it today",
  "what date is it",
  "what's the date",
  "what is the date",
  "what is today's date",
  "today's date",
  "vilket datum är det",
  "vilken dag är det",
  "vilken dag är det idag",
  "dagens datum",
]);
const POLITE_PREFIX = /^(please tell me|could you tell me|can you tell me|please|snälla säg|snälla)\s+/u;
const POLITE_SUFFIX = /\s+(please|tack|snälla)$/u;
const LOCAL_PATTERN =
  /\b(klockan|what time|what's the time|hur mycket är klockan|datum|what day|vilken dag|what date|vilket datum|today'?s date|dagens datum|väder|vädret|weather|forecast|prognos|hello|hi|hej|hallå|thanks|thank you|tack|hur mår|how are you|god morgon|good morning|good night|god natt|läget|capital of|huvudstad|who wrote|vem skrev|who is|vem är|what is|vad är|vad betyder|what does|how many|hur många|varför|why is|why do)\b/iu;

export function classifyQuestion(text: string): AnswerPath {
  const question = text.trim();
  if (question.length === 0) return "bot";
  if (BOT_PATTERN.test(question)) return "bot";
  if (LOCAL_PATTERN.test(question)) return "local";
  return "bot";
}

export function questionLanguage(text: string): "sv" | "en" {
  const lower = text.toLowerCase();
  const swedish =
    /[åäö]/.test(lower) || /\b(vad|vem|hur|klockan|väder|vädret|hej|tack|datum|vilken|vilket)\b/.test(lower);
  return swedish ? "sv" : "en";
}

export function clockReply(text: string, now: Date, language: "sv" | "en"): string | null {
  const question = wholeQuestion(text);
  if (TIME_QUESTIONS.has(question)) return formatTime(now, language);
  if (DATE_QUESTIONS.has(question)) return formatDate(now, language);
  return null;
}

function wholeQuestion(text: string): string {
  let question = text.trim().toLowerCase().replace(/[?!.,]+$/u, "").replace(/\s+/gu, " ");
  question = question.replace(POLITE_PREFIX, "").replace(POLITE_SUFFIX, "").trim();
  return question.replace(/[?!.,]+$/u, "");
}

export function routeCompleter(input: {
  config: RadioConfig;
  env: NodeJS.ProcessEnv;
  bot: (command: string, usedTokens: number, signal?: AbortSignal) => Promise<Reply>;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  now?: () => Date;
}): (command: string, usedTokens: number, signal?: AbortSignal) => Promise<Reply> {
  const fetchImpl = input.fetchImpl ?? ((url, init) => fetch(url, init));
  const now = input.now ?? (() => new Date());
  return async (command, usedTokens, signal) => {
    const path = classifyQuestion(command);
    if (path === "bot") {
      const reply = await input.bot(command, usedTokens, signal);
      return { ...reply, path: "bot" };
    }
    const local = await answerLocally({
      command,
      config: input.config,
      env: input.env,
      usedTokens,
      fetchImpl,
      now: now(),
      signal,
    });
    return { ...local, path: "local" };
  };
}

async function answerLocally(input: {
  command: string;
  config: RadioConfig;
  env: NodeJS.ProcessEnv;
  usedTokens: number;
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
  now: Date;
  signal?: AbortSignal;
}): Promise<Reply> {
  const idle = { calledModel: false, usedTokens: input.usedTokens, path: "local" as const };
  if (textContainsSecret(input.command, secretValues(input.env))) return { ...idle, text: EN.failed };
  const language = questionLanguage(input.command);
  const clock = clockReply(input.command, input.now, language);
  if (clock !== null) return { ...idle, text: clock };
  const spoken = await replyTo(
    input.command,
    input.config,
    input.usedTokens,
    input.env,
    input.fetchImpl,
    {},
    input.signal,
  );
  return { text: spoken.text, calledModel: spoken.calledModel, usedTokens: spoken.usedTokens, path: "local" };
}

function formatTime(now: Date, language: "sv" | "en"): string {
  switch (language) {
    case "en":
      return `It is ${now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}.`;
    case "sv": {
      const hours = now.getHours();
      const minutes = now.getMinutes().toString().padStart(2, "0");
      return `Klockan är ${hours}.${minutes}.`;
    }
    default: {
      const unreachable: never = language;
      return unreachable;
    }
  }
}

function formatDate(now: Date, language: "sv" | "en"): string {
  switch (language) {
    case "en":
      return `Today is ${now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}.`;
    case "sv":
      return `Idag är ${now.toLocaleDateString("sv-SE", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}.`;
    default: {
      const unreachable: never = language;
      return unreachable;
    }
  }
}
