import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import {
  hostNeedsResolution,
  isLocalModelBaseUrl,
  normalizeHost,
  resolvedAddressesAreLocal,
  resolvedAddressesAreLoopback,
} from "./local-url.ts";
import { EN } from "./messages.ts";
import { scrubError } from "./secrets.ts";

export const SEARCH_TIMEOUT_MS = 15_000;
const SPOKEN_HITS = 3;
const KEPT_HITS = 8;

export type SearchHit = { title: string; content: string; url?: string };

export type SearchFailure = "remote" | "key" | "failed";

export type SearchSession = {
  search(query: string): Promise<{ ok: true; hits: readonly SearchHit[] } | { ok: false; reason: SearchFailure }>;
};

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;
type LookupHost = (hostname: string) => Promise<readonly string[]>;

export function webSearchTerms(utterance: string): string {
  const bare = utterance.trim().replace(/[.!?]+$/g, "").replace(/\s+/g, " ").trim();
  const stripped = bare.replace(/^(?:please\s+)?(?:search(?:\s+the\s+web)?(?:\s+for)?|look\s+up)(?:\s+|$)/i, "").trim();
  return clip(stripped, 200);
}

export function outboundSearchQuery(utterance: string, protectedText: readonly string[]): string | null {
  const query = webSearchTerms(utterance);
  if (query.length === 0) return null;
  if (holdsProtected(query, protectedText)) return null;
  return query;
}

export function outboundAudioQuery(
  utterance: string,
  protectedText: readonly string[],
): { ok: true; query: string } | { ok: false; reason: "empty" | "protected" } {
  const withoutUrls = utterance.replace(/https?:\/\/\S+/gi, " ");
  const bare = withoutUrls.trim().replace(/[.!?]+$/g, "").replace(/\s+/g, " ").trim();
  const stripped = bare.replace(/^(?:please\s+)?(?:turn on|play|put on|start)(?:\s+|$)/i, "").trim();
  const query = clip(stripped, 200);
  if (query.length === 0) return { ok: false, reason: "empty" };
  if (holdsProtected(query, protectedText)) return { ok: false, reason: "protected" };
  return { ok: true, query };
}

export function speakHits(hits: readonly SearchHit[]): string {
  const lines: string[] = [];
  for (const hit of hits) {
    const title = clip(hit.title, 80);
    const content = clip(hit.content, 160);
    if (title.length === 0 && content.length === 0) continue;
    if (title.length === 0) lines.push(content);
    else if (content.length === 0) lines.push(title);
    else lines.push(`${title}. ${content}`);
    if (lines.length >= SPOKEN_HITS) break;
  }
  if (lines.length === 0) return EN.webSearchEmpty;
  return `Here is what I found. ${lines.join(" ")}`;
}

export function openSearchSession(
  env: NodeJS.ProcessEnv,
  fetchImpl: FetchImpl,
  options: { lookupHost?: LookupHost } = {},
): SearchSession {
  const baseUrl = (env.RADIO_DAYS_SEARCH_URL ?? "").trim();
  const token = env.RADIO_DAYS_SEARCH_TOKEN ?? "";
  return {
    search: (query) => searchLocal(baseUrl, token, query, fetchImpl, options.lookupHost ?? defaultLookup),
  };
}

export async function answerWebSearch(input: {
  utterance: string;
  protectedText: readonly string[];
  session: SearchSession;
  usedTokens: number;
}): Promise<{ text: string; calledModel: false; usedTokens: number }> {
  const query = outboundSearchQuery(input.utterance, input.protectedText);
  if (query === null) return { text: EN.failed, calledModel: false, usedTokens: input.usedTokens };
  const found = await input.session.search(query);
  if (!found.ok) return { text: searchFailureText(found.reason), calledModel: false, usedTokens: input.usedTokens };
  return { text: speakHits(found.hits), calledModel: false, usedTokens: input.usedTokens };
}

export function searchFailureText(reason: SearchFailure): string {
  switch (reason) {
    case "remote":
      return EN.webSearchRemote;
    case "key":
      return EN.webSearchKey;
    case "failed":
      return EN.webSearchFailed;
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
}

function holdsProtected(query: string, protectedText: readonly string[]): boolean {
  const haystack = query.toLowerCase();
  return protectedText.some((text) => {
    const needle = text.trim().toLowerCase();
    return needle.length > 0 && haystack.includes(needle);
  });
}

async function defaultLookup(hostname: string): Promise<readonly string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

type Prepared = { ok: true; endpoint: URL } | { ok: false; reason: "remote" | "key" };

async function prepareSearch(baseUrl: string, token: string, lookupHost: LookupHost): Promise<Prepared> {
  let endpoint: URL;
  try {
    endpoint = new URL(baseUrl.trim());
  } catch {
    return { ok: false, reason: "remote" };
  }
  if (!isLocalModelBaseUrl(endpoint.toString())) return { ok: false, reason: "remote" };

  let addresses: readonly string[];
  if (hostNeedsResolution(endpoint.hostname)) {
    try {
      addresses = await lookupHost(endpoint.hostname);
    } catch {
      return { ok: false, reason: "remote" };
    }
    if (!resolvedAddressesAreLocal(addresses)) return { ok: false, reason: "remote" };
    const pinned = addresses[0];
    if (pinned === undefined) return { ok: false, reason: "remote" };
    endpoint.hostname = isIP(pinned) === 6 ? `[${pinned}]` : pinned;
  } else {
    addresses = [normalizeHost(endpoint.hostname)];
    if (!resolvedAddressesAreLocal(addresses)) return { ok: false, reason: "remote" };
  }

  endpoint.search = "";
  endpoint.hash = "";
  endpoint.username = "";
  endpoint.password = "";
  if (token.trim().length > 0 && endpoint.protocol !== "https:" && !resolvedAddressesAreLoopback(addresses)) {
    return { ok: false, reason: "key" };
  }
  return { ok: true, endpoint };
}

async function searchLocal(
  baseUrl: string,
  token: string,
  query: string,
  fetchImpl: FetchImpl,
  lookupHost: LookupHost,
): Promise<{ ok: true; hits: readonly SearchHit[] } | { ok: false; reason: SearchFailure }> {
  if (baseUrl.trim().length === 0) return { ok: false, reason: "failed" };
  const prepared = await prepareSearch(baseUrl, token, lookupHost);
  if (!prepared.ok) return prepared;
  const url = new URL(prepared.endpoint.toString());
  const path = url.pathname.replace(/\/$/, "");
  url.pathname = path.endsWith("/search") ? path : `${path}/search`;
  url.search = "";
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("language", "en");
  const secret = token.trim();
  const headers: Record<string, string> = {};
  if (secret.length > 0) headers.authorization = `Bearer ${secret}`;
  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
  } catch (error) {
    void scrubError(error, [secret], EN.webSearchFailed);
    return { ok: false, reason: "failed" };
  }
  if ((response.status >= 300 && response.status < 400) || (response.url !== "" && !isLocalModelBaseUrl(response.url))) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, reason: "remote" };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, reason: "failed" };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    void scrubError(error, [secret], EN.webSearchFailed);
    return { ok: false, reason: "failed" };
  }
  return { ok: true, hits: readHits(payload) };
}

function readHits(payload: unknown): SearchHit[] {
  const rows = record(payload)?.results;
  if (!Array.isArray(rows)) return [];
  const hits: SearchHit[] = [];
  for (const row of rows) {
    const value = record(row);
    if (value === null) continue;
    const title = typeof value.title === "string" ? value.title : "";
    const content = typeof value.content === "string" ? value.content : "";
    const url = typeof value.url === "string" ? value.url.trim() : "";
    if (title.trim().length === 0 && content.trim().length === 0 && url.length === 0) continue;
    const hit: SearchHit = { title, content };
    if (url.length > 0) hit.url = url;
    hits.push(hit);
    if (hits.length >= KEPT_HITS) break;
  }
  return hits;
}

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) out[key] = entry;
  return out;
}

function clip(value: string, max: number): string {
  let spaced = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    spaced += code >= 32 && code !== 127 ? char : " ";
  }
  const cleaned = spaced.replace(/\s+/g, " ").trim();
  if (cleaned.length <= max) return cleaned;
  return cleaned.slice(0, max).trim();
}
