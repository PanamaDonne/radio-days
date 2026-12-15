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
import { stripCourtesyPhrases } from "./music-request.ts";
import { musicNetworkAllows } from "./network-rule.ts";
import { scrubError } from "./secrets.ts";

export const SEARCH_TIMEOUT_MS = 15_000;
export const SEARCH_RETRY_MS = 5_000;
const KEPT_HITS = 8;

export type SearchHit = { title: string; content: string; url?: string };

export type SearchFailure = "remote" | "key" | "failed";

export type SearchSession = {
  search(query: string): Promise<{ ok: true; hits: readonly SearchHit[] } | { ok: false; reason: SearchFailure }>;
};

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;
type LookupHost = (hostname: string) => Promise<readonly string[]>;
type Wait = (ms: number) => Promise<void>;
type LocalSearch = { ok: true; hits: readonly SearchHit[]; enginesDown: boolean } | { ok: false; reason: SearchFailure };

export function webSearchTerms(utterance: string): string {
  const bare = utterance.trim().replace(/[.!?]+$/g, "").replace(/\s+/g, " ").trim();
  const stripped = bare.replace(/^(?:please\s+)?(?:search(?:\s+the\s+web)?(?:\s+for)?|look\s+up)(?:\s+|$)/i, "").trim();
  return clip(stripped, 200);
}

export function outboundAudioQuery(
  utterance: string,
  protectedText: readonly string[],
): { ok: true; query: string } | { ok: false; reason: "empty" | "protected" } {
  const withoutUrls = utterance.replace(/https?:\/\/\S+/gi, " ");
  let current = withoutUrls.trim().replace(/[.!?]+$/g, "").replace(/\s+/g, " ").trim();
  const lead = /^(?:turn on|play|put on|start)(?:\s+|$)/i;
  for (let guard = 0; guard < 4; guard += 1) {
    const next = stripCourtesyPhrases(current).replace(lead, "").trim();
    if (next === current) break;
    current = next;
  }
  const query = dropLeadingRadioFiller(widenStationCode(clip(current, 200)));
  if (query.length === 0) return { ok: false, reason: "empty" };
  if (holdsProtected(query, protectedText)) return { ok: false, reason: "protected" };
  return { ok: true, query };
}

// A code such as P1 is too short for a web search, so the query names radio in general.
function widenStationCode(query: string): string {
  if (!/^[\p{L}]{1,3}\d{1,2}$/u.test(query)) return query;
  return `${query} radio`;
}

// "Play some jazz radio" is a request for jazz. The filler word is not the station.
// A longer title that merely mentions radio, such as "Some Girls on the radio", stays whole.
function dropLeadingRadioFiller(query: string): string {
  const match = /^(?:some|a|an)\s+((?:\S+\s+){0,2}\S+)$/i.exec(query);
  const rest = match?.[1];
  if (rest === undefined || !/\b(?:radio|station)\b/i.test(rest)) return query;
  return rest;
}

export function openSearchSession(
  env: NodeJS.ProcessEnv,
  fetchImpl: FetchImpl,
  options: { lookupHost?: LookupHost; wait?: Wait } = {},
): SearchSession {
  const baseUrl = (env.RADIO_DAYS_SEARCH_URL ?? "").trim();
  const token = env.RADIO_DAYS_SEARCH_TOKEN ?? "";
  const lookupHost = options.lookupHost ?? defaultLookup;
  const wait = options.wait ?? waitForSearchRetry;
  return {
    search: (query) => searchWithRetry(baseUrl, token, query, fetchImpl, lookupHost, wait),
  };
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

async function searchWithRetry(
  baseUrl: string,
  token: string,
  query: string,
  fetchImpl: FetchImpl,
  lookupHost: LookupHost,
  wait: Wait,
): Promise<{ ok: true; hits: readonly SearchHit[] } | { ok: false; reason: SearchFailure }> {
  const first = await searchLocal(baseUrl, token, query, fetchImpl, lookupHost);
  if (!first.ok || !first.enginesDown) return published(first);
  await wait(SEARCH_RETRY_MS);
  const second = await searchLocal(baseUrl, token, query, fetchImpl, lookupHost);
  if (!second.ok) return second;
  if (second.enginesDown) return { ok: false, reason: "failed" };
  return { ok: true, hits: second.hits };
}

function published(found: LocalSearch): { ok: true; hits: readonly SearchHit[] } | { ok: false; reason: SearchFailure } {
  if (!found.ok) return found;
  return { ok: true, hits: found.hits };
}

function waitForSearchRetry(ms: number): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms);
  });
}

async function searchLocal(
  baseUrl: string,
  token: string,
  query: string,
  fetchImpl: FetchImpl,
  lookupHost: LookupHost,
): Promise<LocalSearch> {
  if (!musicNetworkAllows("web-search")) return { ok: false, reason: "failed" };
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
  const hits = readHits(payload);
  return { ok: true, hits, enginesDown: hits.length === 0 && unresponsiveEngines(payload) };
}

function unresponsiveEngines(payload: unknown): boolean {
  const listed = record(payload)?.unresponsive_engines;
  return Array.isArray(listed) && listed.length > 0;
}

function readHits(payload: unknown): SearchHit[] {
  const body = record(payload);
  const hits: SearchHit[] = [];
  collectHits(body?.results, hits, false);
  collectHits(body?.infoboxes, hits, true);
  return hits;
}

function collectHits(rows: unknown, hits: SearchHit[], infobox: boolean): void {
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    if (hits.length >= KEPT_HITS) return;
    const value = record(row);
    if (value === null) continue;
    const rawTitle = infobox ? value.infobox : value.title;
    const title = typeof rawTitle === "string" ? rawTitle : "";
    const content = typeof value.content === "string" ? value.content : "";
    const rawUrl = infobox ? infoboxUrl(value) : typeof value.url === "string" ? value.url : "";
    const url = rawUrl.trim();
    if (title.trim().length === 0 && content.trim().length === 0 && url.length === 0) continue;
    const hit: SearchHit = { title, content };
    if (url.length > 0) hit.url = url;
    hits.push(hit);
  }
}

function infoboxUrl(value: Record<string, unknown>): string {
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (/^https?:\/\//i.test(id)) return id;
  if (!Array.isArray(value.urls)) return "";
  for (const item of value.urls) {
    const row = record(item);
    const url = typeof row?.url === "string" ? row.url.trim() : "";
    if (/^https?:\/\//i.test(url)) return url;
  }
  return "";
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
