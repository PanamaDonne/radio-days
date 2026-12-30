import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import {
  hostNeedsResolution,
  isLocalModelBaseUrl,
  normalizeHost,
  resolvedAddressesAreLocal,
  resolvedAddressesAreLoopback,
} from "./local-url.ts";
import { scrubError } from "./secrets.ts";
import { EN } from "./messages.ts";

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
  lookupHost?: (hostname: string) => Promise<readonly string[]>;
  systemPrompt?: string;
  temperature?: number;
  jsonObject?: boolean;
  signal?: AbortSignal;
};

async function defaultLookup(hostname: string): Promise<readonly string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

export type ChatResult = {
  calledModel: boolean;
  text: string;
  usedTokens: number;
};

const SYSTEM_PROMPT =
  "You are Radio Days. Answer briefly in Swedish, in 1–3 sentences, with no markdown, lists, or links. If the user writes in English, answer in English.";

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export async function completeChat(input: ChatInput): Promise<ChatResult> {
  const idle = {
    calledModel: false,
    usedTokens: input.usedTokens,
  };
  if (!isLocalModelBaseUrl(input.baseUrl)) {
    return { ...idle, text: EN.modelRemote };
  }
  if (input.model.trim().length === 0) {
    return { ...idle, text: EN.modelMissing };
  }

  const messages: { role: string; content: string }[] = [
    { role: "system", content: input.systemPrompt ?? SYSTEM_PROMPT },
    { role: "user", content: input.userText },
  ];
  const secrets = [input.apiKey, input.userText];
  const promptTokens = messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
  if (input.usedTokens + promptTokens > input.tokenCap) {
    return { ...idle, text: EN.tokenCap };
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

  let addresses: readonly string[];
  if (hostNeedsResolution(endpoint.hostname)) {
    try {
      addresses = await (input.lookupHost ?? defaultLookup)(endpoint.hostname);
    } catch {
      return { ...idle, text: EN.modelRemote };
    }
    if (!resolvedAddressesAreLocal(addresses)) {
      return { ...idle, text: EN.modelRemote };
    }
    const pinned = addresses[0];
    if (pinned === undefined) return { ...idle, text: EN.modelRemote };
    endpoint.hostname = isIP(pinned) === 6 ? `[${pinned}]` : pinned;
  } else {
    addresses = [normalizeHost(endpoint.hostname)];
  }

  const apiKey = input.apiKey.trim();
  if (apiKey.length > 0 && endpoint.protocol !== "https:" && !resolvedAddressesAreLoopback(addresses)) {
    return { ...idle, text: EN.keyOnLan };
  }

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
        ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
        ...(input.jsonObject === true ? { response_format: { type: "json_object" } } : {}),
      }),
      redirect: "manual",
      signal:
        input.signal === undefined
          ? AbortSignal.timeout(CHAT_TIMEOUT_MS)
          : AbortSignal.any([AbortSignal.timeout(CHAT_TIMEOUT_MS), input.signal]),
    });
  } catch (error) {
    throw scrubError(error, secrets, EN.failed);
  }

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    return { ...idle, text: EN.modelRemote };
  }
  if (response.url !== "" && !isLocalModelBaseUrl(response.url)) {
    await response.body?.cancel().catch(() => undefined);
    return { ...idle, text: EN.modelRemote };
  }

  if (!response.ok) {
    await response.text().catch(() => "");
    const statusLine = `Provider ${input.providerId} returned HTTP ${response.status}`;
    throw scrubError(new Error(statusLine), secrets, statusLine);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw scrubError(error, secrets, EN.failed);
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
    throw new Error(EN.failed);
  }
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error(EN.failed);
  }
  const first: unknown = choices[0];
  if (typeof first !== "object" || first === null || !("message" in first)) {
    throw new Error(EN.failed);
  }
  const message = first.message;
  if (typeof message !== "object" || message === null || !("content" in message)) {
    throw new Error(EN.failed);
  }
  if (typeof message.content !== "string" || message.content.trim().length === 0) {
    throw new Error(EN.failed);
  }
  return message.content.trim();
}

function readTotalTokens(payload: unknown): number | null {
  if (typeof payload !== "object" || payload === null || !("usage" in payload)) return null;
  const usage = payload.usage;
  if (typeof usage !== "object" || usage === null || !("total_tokens" in usage)) return null;
  return typeof usage.total_tokens === "number" ? usage.total_tokens : null;
}
