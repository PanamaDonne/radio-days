import { EN } from "./messages.ts";
import type { MusicSubject } from "./music/log.ts";
import { isInstructionText, speakableLabel } from "./music/plain-text.ts";
import { musicNetworkAllows } from "./network-rule.ts";
import {
  checkPlayableStream,
  readLimitedBody,
  stationResolvesPublic,
  STREAM_TIMEOUT_MS,
  STATION_DEADLINE_MS,
  urlsInText,
  urlWasSpoken,
  wordOnBoundary,
  type StationLookup,
} from "./station.ts";
import { outboundAudioQuery, searchFailureText, type SearchHit, type SearchSession } from "./web-search.ts";

const PAGE_BYTES = 131_072;
const MAX_SHOW_PAGES = 4;
const MAX_EPISODE_PROBES = 4;
const SHOW_SKIP = new Set([
  "a",
  "an",
  "and",
  "can",
  "episode",
  "episodes",
  "for",
  "from",
  "latest",
  "of",
  "play",
  "please",
  "podcast",
  "podcasts",
  "put",
  "start",
  "the",
  "you",
]);

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

type Episode = { title: string; date: number; url: string };

export type EpisodePlay =
  | { ok: true; text: string; url: string; subject: MusicSubject }
  | { ok: false; text: string };

export function isEpisodeRequest(utterance: string): boolean {
  return /\bepisodes?\b/i.test(utterance) && /\bpodcasts?\b/i.test(utterance);
}

// The spoken request is "play the latest episode of X podcast". Search engines
// match the show, not that sentence.
export function episodeSearchQuery(query: string): string {
  const named = /\bepisodes?\s+of\s+(?:the\s+)?(.+?)\s+podcasts?\b/i.exec(query);
  const show = named?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  if (show.length === 0 || show.length > 120) return query;
  return `${show} podcast`;
}

export async function findPodcastEpisode(input: {
  utterance: string;
  protectedText: readonly string[];
  session: SearchSession;
  fetchImpl: FetchImpl;
  lookupHost?: StationLookup;
  secrets: readonly string[];
  signal?: AbortSignal;
}): Promise<EpisodePlay> {
  if (!musicNetworkAllows("web-radio")) return { ok: false, text: EN.episodeFailed };
  const query = outboundAudioQuery(input.utterance, input.protectedText);
  if (!query.ok) return { ok: false, text: query.reason === "protected" ? EN.failed : EN.episodeFailed };
  const searched = episodeSearchQuery(query.query);
  const found = await input.session.search(searched);
  if (!found.ok) return { ok: false, text: searchFailureText(found.reason) };
  if (found.hits.length === 0) return { ok: false, text: EN.webSearchEmpty };
  const signal = input.signal ?? AbortSignal.timeout(STATION_DEADLINE_MS);
  const words = showWords(searched);
  const ranked = found.hits
    .map((hit, index) => ({ hit, index, score: showScore(hit, words) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, MAX_SHOW_PAGES);
  for (const item of ranked) {
    if (signal.aborted) break;
    const played = await episodeFromHit(item.hit, input, signal);
    if (played !== null) return played;
  }
  return { ok: false, text: EN.episodeFailed };
}

async function episodeFromHit(
  hit: SearchHit,
  input: {
    utterance: string;
    fetchImpl: FetchImpl;
    lookupHost?: StationLookup;
    secrets: readonly string[];
  },
  signal: AbortSignal,
): Promise<EpisodePlay | null> {
  const page = hit.url?.trim() ?? "";
  if (page.length === 0 || !pageAllowed(page) || urlWasSpoken(input.utterance, page)) return null;
  const showName = speakableLabel(hit.title, input.secrets);
  if (isEpisodeFile(page)) return probeEpisode(page, showName, showName, input, signal, false);
  const document = await readPage(page, input.fetchImpl, input.lookupHost, signal);
  if (document === null) return null;
  let episodes = episodesInDocument(document.text, document.type, page);
  if (episodes.length === 0 && !looksLikeFeed(document.type, document.text)) {
    const feed = feedLink(document.text, page);
    if (feed !== null && feed !== page) {
      const body = await readPage(feed, input.fetchImpl, input.lookupHost, signal);
      if (body !== null) episodes = episodesInFeed(body.text);
    }
  }
  if (episodes.length === 0) episodes = audioSources(document.text, page);
  const ordered = [...episodes].sort((left, right) => right.date - left.date);
  let probes = 0;
  for (const episode of ordered) {
    if (signal.aborted || probes >= MAX_EPISODE_PROBES) break;
    const spoken = speakableLabel(episode.title, input.secrets);
    if ((episode.title.trim().length > 0 && spoken.length === 0) || isInstructionText(episode.title)) continue;
    if (!isEpisodeFile(episode.url)) continue;
    probes += 1;
    const name = spoken.length > 0 ? spoken : showName;
    const played = await probeEpisode(episode.url, name, showName, input, signal, true);
    if (played !== null) return played;
  }
  return null;
}

async function probeEpisode(
  url: string,
  title: string,
  showName: string,
  input: { utterance: string; fetchImpl: FetchImpl; lookupHost?: StationLookup; secrets: readonly string[] },
  signal: AbortSignal,
  followRedirect: boolean,
): Promise<EpisodePlay | null> {
  const name = speakableLabel(title, input.secrets);
  if (name.length === 0) return null;
  const opened = await checkPlayableStream(url, input.fetchImpl, input.lookupHost, {
    hint: input.utterance,
    blocked: urlsInText(input.utterance),
    signal,
    fromPage: true,
    finiteFile: true,
    followOneRedirect: followRedirect,
  });
  if (!opened.ok) return null;
  const show = speakableLabel(showName, input.secrets);
  return {
    ok: true,
    text: `Playing ${name}.`,
    url: opened.url,
    subject: { title: name, artist: show === name ? "" : show },
  };
}

function showWords(query: string): string[] {
  const words = query.match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.map((word) => word.toLowerCase()).filter((word) => word.length >= 2 && !SHOW_SKIP.has(word)))];
}

function showScore(hit: SearchHit, words: readonly string[]): number {
  const hay = `${hit.title}\n${hit.url ?? ""}\n${hit.content}`;
  let score = 0;
  for (const word of words) {
    if (wordOnBoundary(hay, word)) score += 3;
  }
  if (score === 0) return 0;
  if (/\b(?:podcast|episode|rss)\b/i.test(hay)) score += 2;
  return score;
}

async function readPage(
  url: string,
  fetchImpl: FetchImpl,
  lookupHost: StationLookup | undefined,
  signal: AbortSignal,
): Promise<{ text: string; type: string } | null> {
  if (signal.aborted || !(await stationResolvesPublic(url, lookupHost))) return null;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(STREAM_TIMEOUT_MS)]),
    });
  } catch {
    return null;
  }
  if (response.status < 200 || response.status >= 300) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  const type = (response.headers.get("content-type") ?? "").toLowerCase();
  if (!type.includes("html") && !type.includes("xml") && !type.includes("json") && type.length > 0) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  try {
    const bytes = await readLimitedBody(response, PAGE_BYTES);
    return { text: new TextDecoder().decode(bytes), type };
  } catch {
    return null;
  }
}

function episodesInDocument(text: string, contentType: string, baseUrl: string): Episode[] {
  if (looksLikeFeed(contentType, text)) return episodesInFeed(text);
  return jsonLdEpisodes(text, baseUrl);
}

function looksLikeFeed(contentType: string, text: string): boolean {
  const type = contentType.toLowerCase();
  if (type.includes("xml") || type.includes("rss") || type.includes("atom")) return true;
  return /^\s*(<\?xml|<rss\b|<feed\b)/i.test(text);
}

function jsonLdEpisodes(html: string, baseUrl: string): Episode[] {
  const found: Episode[] = [];
  const seen = new Set<string>();
  const pattern = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(pattern)) {
    const raw = match[1];
    if (raw === undefined) continue;
    try {
      collectEpisodes(JSON.parse(raw) as unknown, baseUrl, found, seen);
    } catch {
      continue;
    }
  }
  return found;
}

function collectEpisodes(value: unknown, baseUrl: string, found: Episode[], seen: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectEpisodes(item, baseUrl, found, seen);
    return;
  }
  if (!isRecord(value)) return;
  if (isEpisodeType(value["@type"])) {
    const url = mediaUrl(value, baseUrl);
    const title = typeof value.name === "string" ? value.name : "";
    const published = typeof value.datePublished === "string" ? Date.parse(value.datePublished) : Number.NaN;
    if (url !== null && !seen.has(url)) {
      seen.add(url);
      found.push({ title, date: Number.isFinite(published) ? published : 0, url });
    }
  }
  for (const nested of Object.values(value)) {
    if (typeof nested === "object" && nested !== null) collectEpisodes(nested, baseUrl, found, seen);
  }
}

function isEpisodeType(type: unknown): boolean {
  const types = Array.isArray(type) ? type : [type];
  return types.some((item) => typeof item === "string" && /PodcastEpisode$/i.test(item));
}

function mediaUrl(value: Record<string, unknown>, baseUrl: string): string | null {
  const candidates: unknown[] = [];
  if (typeof value.contentUrl === "string") candidates.push(value.contentUrl);
  const media = value.associatedMedia;
  if (Array.isArray(media)) candidates.push(...media);
  else if (media !== undefined) candidates.push(media);
  for (const item of candidates) {
    const raw = typeof item === "string" ? item : isRecord(item) && typeof item.contentUrl === "string" ? item.contentUrl : "";
    const absolute = absoluteHttp(raw, baseUrl);
    if (absolute !== null) return absolute;
  }
  return null;
}

function episodesInFeed(xml: string): Episode[] {
  const found: Episode[] = [];
  const seen = new Set<string>();
  const items = xml.split(/<item\b/i).slice(1);
  const entries = items.length > 0 ? items : xml.split(/<entry\b/i).slice(1);
  for (const item of entries) {
    const enclosure = /<enclosure\b[^>]*>/i.exec(item)?.[0] ?? "";
    const raw = attributeFromTag(enclosure, "url");
    const type = attributeFromTag(enclosure, "type") ?? "";
    if (raw === null || !type.toLowerCase().startsWith("audio/")) continue;
    if (!isEpisodeFile(raw) || seen.has(raw)) continue;
    seen.add(raw);
    const title = textTag(item, "title");
    const date = Date.parse(textTag(item, "pubDate") || textTag(item, "published"));
    found.push({ title, date: Number.isFinite(date) ? date : 0, url: raw });
  }
  return found;
}

function feedLink(html: string, baseUrl: string): string | null {
  const pattern = /<link\b[^>]*>/gi;
  for (const match of html.matchAll(pattern)) {
    const tag = match[0] ?? "";
    const rel = attributeFromTag(tag, "rel");
    const type = attributeFromTag(tag, "type") ?? "";
    const href = attributeFromTag(tag, "href");
    if (href === null || rel === null || !/\balternate\b/i.test(rel)) continue;
    if (!/rss|atom|xml/i.test(type)) continue;
    const absolute = absoluteHttp(href, baseUrl);
    if (absolute !== null) return absolute;
  }
  return null;
}

function audioSources(html: string, baseUrl: string): Episode[] {
  const found: Episode[] = [];
  const seen = new Set<string>();
  const pattern = /<(?:audio|source)\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
  for (const match of html.matchAll(pattern)) {
    const absolute = absoluteHttp(match[1] ?? "", baseUrl);
    if (absolute === null || !isEpisodeFile(absolute) || seen.has(absolute)) continue;
    seen.add(absolute);
    found.push({ title: "", date: 0, url: absolute });
  }
  return found;
}

function textTag(item: string, name: string): string {
  const match = new RegExp(`<${name}\\b[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${name}>`, "i").exec(item);
  return (match?.[1] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function attributeFromTag(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, "i").exec(tag);
  const value = match?.[1];
  return value === undefined || value.length === 0 ? null : value;
}

function absoluteHttp(raw: string, baseUrl: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const url = new URL(trimmed, baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username.length > 0 || url.password.length > 0) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function isEpisodeFile(url: string): boolean {
  try {
    return /\.(?:mp3|m4a|aac|ogg|opus|flac|wav)$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

function pageAllowed(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
