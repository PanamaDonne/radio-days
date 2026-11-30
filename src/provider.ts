import { isLocalModelBaseUrl } from "./local-url.ts";
import { scrubError } from "./secrets.ts";
import { SV } from "./swedish.ts";

export const CHAT_TIMEOUT_MS = 15_000;

export type ChatInput = {
  apiKey: string;
  baseUrl: string;
  model: string;
  providerId: string;
  userText: string;
  tokenCap: number;
  usedTokens: number;
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
};

export type ChatResult = {
  calledModel: boolean;
  text: string;
  usedTokens: number;
};

const SYSTEM_PROMPT = "Du är Radio Days och svarar kort på svenska. Du har inga verktyg.";

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export async function completeChat(input: ChatInput): Promise<ChatResult> {
  const idle = {
    calledModel: false,
    usedTokens: input.usedTokens,
  };
  if (!isLocalModelBaseUrl(input.baseUrl)) {
    return { ...idle, text: SV.modelRemote };
  }
  if (input.model.trim().length === 0) {
    return { ...idle, text: SV.modelMissing };
  }

  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: input.userText },
  ];
  const promptTokens = messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
  if (input.usedTokens + promptTokens > input.tokenCap) {
    return { ...idle, text: SV.tokenCap };
  }

  const remaining = input.tokenCap - input.usedTokens - promptTokens;
  const reserve = Math.max(1, Math.min(300, remaining));
  const endpoint = new URL(input.baseUrl.trim());
  const path = endpoint.pathname.replace(/\/$/, "");
  endpoint.pathname = `${path}/chat/completions`;
  endpoint.search = "";
  endpoint.hash = "";
  endpoint.username = "";
  endpoint.password = "";

  const apiKey = input.apiKey.trim();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (apiKey.length > 0) headers.authorization = `Bearer ${apiKey}`;

  let response: Response;
  try {
    response = await input.fetchImpl(endpoint.toString(), {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: input.model,
        messages,
        max_tokens: reserve,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
    });
  } catch (error) {
    throw scrubError(error, [input.apiKey], SV.failed);
  }

  if (!response.ok) {
    await response.text().catch(() => "");
    const statusLine = `Provider ${input.providerId} returned HTTP ${response.status}`;
    throw scrubError(new Error(statusLine), [input.apiKey], statusLine);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw scrubError(error, [input.apiKey], SV.failed);
  }

  const text = readContent(payload);
  const tokens = readTotalTokens(payload) ?? promptTokens + reserve;
  return {
    calledModel: true,
    text,
    usedTokens: input.usedTokens + tokens,
  };
}

function readContent(payload: unknown): string {
  if (typeof payload !== "object" || payload === null || !("choices" in payload)) {
    throw new Error(SV.failed);
  }
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error(SV.failed);
  }
  const first: unknown = choices[0];
  if (typeof first !== "object" || first === null || !("message" in first)) {
    throw new Error(SV.failed);
  }
  const message = first.message;
  if (typeof message !== "object" || message === null || !("content" in message)) {
    throw new Error(SV.failed);
  }
  if (typeof message.content !== "string" || message.content.trim().length === 0) {
    throw new Error(SV.failed);
  }
  return message.content.trim();
}

function readTotalTokens(payload: unknown): number | null {
  if (typeof payload !== "object" || payload === null || !("usage" in payload)) return null;
  const usage = payload.usage;
  if (typeof usage !== "object" || usage === null || !("total_tokens" in usage)) return null;
  return typeof usage.total_tokens === "number" ? usage.total_tokens : null;
}
