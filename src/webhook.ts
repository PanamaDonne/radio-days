import { isIP } from "node:net";

import { configuredEnv } from "./env.ts";
import { isLocalModelBaseUrl, normalizeHost, resolvedAddressesAreLoopback } from "./local-url.ts";
import { EN } from "./messages.ts";
import { scrubError } from "./secrets.ts";

export const WEBHOOK_POST_TIMEOUT_MS = 15_000;
export const DEFAULT_REPLY_TIMEOUT_MS = 120_000;
export const MIN_REPLY_TIMEOUT_MS = 1_000;
export const MAX_REPLY_TIMEOUT_MS = 600_000;

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type BotConfig = {
  webhookUrl: string;
  webhookSecret: string;
  callbackUrl: string;
  callbackSecret: string;
  timeoutMs: number;
};

export function replyTimeoutMs(env: NodeJS.ProcessEnv): number {
  const raw = configuredEnv(env, "RADIO_DAYS_WEBHOOK_TIMEOUT_MS");
  if (raw === undefined) return DEFAULT_REPLY_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < MIN_REPLY_TIMEOUT_MS || parsed > MAX_REPLY_TIMEOUT_MS) {
    return DEFAULT_REPLY_TIMEOUT_MS;
  }
  return parsed;
}

export function readBotConfig(env: NodeJS.ProcessEnv): BotConfig | null {
  const webhookUrl = configuredEnv(env, "RADIO_DAYS_WEBHOOK_URL");
  const webhookSecret = configuredEnv(env, "RADIO_DAYS_WEBHOOK_SECRET");
  const callbackUrl = configuredEnv(env, "RADIO_DAYS_CALLBACK_URL");
  const callbackSecret = configuredEnv(env, "RADIO_DAYS_CALLBACK_SECRET");
  if (
    webhookUrl === undefined ||
    webhookSecret === undefined ||
    callbackUrl === undefined ||
    callbackSecret === undefined
  ) {
    return null;
  }
  if (!isWebhookUrl(webhookUrl) || !isCallbackUrl(callbackUrl)) return null;
  return {
    webhookUrl,
    webhookSecret,
    callbackUrl,
    callbackSecret,
    timeoutMs: replyTimeoutMs(env),
  };
}

export function isWebhookUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.username !== "" || url.password !== "") return false;
  if (url.hostname.length === 0) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;
  return isLoopbackHttp(url.hostname);
}

export function isCallbackUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  return url.hostname.length > 0;
}

export function callbackPath(callbackUrl: string): string {
  const url = new URL(callbackUrl);
  return url.pathname.length === 0 ? "/" : url.pathname;
}

export async function postWebhook(input: {
  config: BotConfig;
  transcript: string;
  requestId: string;
  fetchImpl: FetchLike;
  signal?: AbortSignal;
}): Promise<void> {
  const secrets = [input.config.webhookSecret, input.transcript];
  const timeout = AbortSignal.timeout(Math.min(WEBHOOK_POST_TIMEOUT_MS, input.config.timeoutMs));
  const signal = input.signal === undefined ? timeout : AbortSignal.any([timeout, input.signal]);
  let response: Response;
  try {
    response = await input.fetchImpl(input.config.webhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${input.config.webhookSecret}`,
      },
      body: JSON.stringify({
        transcript: input.transcript,
        request_id: input.requestId,
        callback_url: input.config.callbackUrl,
      }),
      redirect: "manual",
      signal,
    });
  } catch (error) {
    throw scrubError(error, secrets, EN.webhookFailed);
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(EN.webhookFailed);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(EN.webhookFailed);
  }
  await response.body?.cancel().catch(() => undefined);
}

function isLoopbackHttp(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (host === "localhost") return true;
  if (isIP(host) === 0) return false;
  return resolvedAddressesAreLoopback([host]) && isLocalModelBaseUrl(`http://${host.includes(":") ? `[${host}]` : host}/`);
}
