import { spawn, type ChildProcess } from "node:child_process";
import { lookup } from "node:dns/promises";
import { lstatSync, unlinkSync } from "node:fs";
import { connect, isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { stationUrlAllowed } from "./admin/state.ts";
import { isHouseAddress, normalizeHost } from "./local-url.ts";
import { EN } from "./messages.ts";
import type { MusicSubject } from "./music/log.ts";
import { isHostileText, isInstructionText, speakableLabel, textContainsSecret } from "./music/plain-text.ts";
import { scrubError } from "./secrets.ts";
import { searchFailureText, type SearchHit, type SearchSession } from "./web-search.ts";
import { envForLocalModels } from "./worker-env.ts";

export const STREAM_TIMEOUT_MS = 8_000;
export const STATION_DEADLINE_MS = STREAM_TIMEOUT_MS;
const SHORT_CLIP_BYTES = 2_000_000;
const MAX_CANDIDATES = 8;
const MAX_PAGE_STREAMS = 3;
const PLAYLIST_SNIFF_BYTES = 8_192;
const PAGE_SNIFF_BYTES = 131_072;
const CLIP_PROBE_BYTES = 16_384;
const CLIP_PROBE_MS = 1_000;
const HINT_SKIP = new Set([
  "a",
  "an",
  "and",
  "can",
  "for",
  "me",
  "on",
  "play",
  "please",
  "put",
  "radio",
  "some",
  "start",
  "station",
  "the",
  "to",
  "turn",
  "you",
]);

type PlayableOptions = {
  hint?: string;
  blocked?: readonly string[];
  signal?: AbortSignal;
  fromPage?: boolean;
  followOneRedirect?: boolean;
  finiteFile?: boolean;
};

type PlayableStream = { ok: true; url: string; metadata: string } | { ok: false; pageWithoutStream: boolean };

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;
type StationProcess = { kill: () => void; on: (event: "error", listener: () => void) => void };
type StationSpawn = (command: string, args: readonly string[], env: NodeJS.ProcessEnv) => StationProcess;

export type StationLookup = (hostname: string) => Promise<readonly string[]>;

let current: StationProcess | null = null;

export function stationIpcPath(): string {
  return join(tmpdir(), "radio-days-mpv.sock");
}

export function stationVolume(level: number): number {
  if (!Number.isInteger(level) || level < 0 || level > 100) return 100;
  return level;
}

export function stationPlayCommand(url: string, volume = 100): { command: string; args: string[] } {
  return {
    command: "mpv",
    args: [
      "--no-config",
      "--no-video",
      "--really-quiet",
      `--volume=${stationVolume(volume)}`,
      "--ytdl=no",
      "--load-scripts=no",
      "--access-references=no",
      `--input-ipc-server=${stationIpcPath()}`,
      "--",
      url,
    ],
  };
}

export function setStationVolume(level: number): Promise<void> {
  const volume = stationVolume(level);
  const path = stationIpcPath();
  return new Promise((resolveDone) => {
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      resolveDone();
      return;
    }
    if (stat.isSymbolicLink() || !stat.isSocket()) {
      resolveDone();
      return;
    }
    const socket = connect(path);
    const timer = setTimeout(() => {
      socket.destroy();
      resolveDone();
    }, 300);
    const done = (): void => {
      clearTimeout(timer);
      resolveDone();
    };
    socket.once("connect", () => {
      socket.end(`${JSON.stringify({ command: ["set_property", "volume", volume] })}\n`);
    });
    socket.once("error", done);
    socket.once("close", done);
  });
}

export function stopStationPlayback(): void {
  current?.kill();
  current = null;
}

export function startStationPlayer(
  url: string,
  env: NodeJS.ProcessEnv,
  spawnImpl: StationSpawn = launchStation,
  volume = 100,
): boolean {
  if (!stationUrlAllowed(url)) return false;
  const launch = stationPlayCommand(url, volume);
  current?.kill();
  const child = spawnImpl(launch.command, launch.args, envForLocalModels(env));
  child.on("error", () => undefined);
  current = child;
  return true;
}

export async function playStationFrame(
  url: string,
  env: NodeJS.ProcessEnv = process.env,
  spawnImpl: StationSpawn = launchStation,
  lookupHost: StationLookup = defaultLookup,
  volume = 100,
): Promise<boolean> {
  if (!(await stationResolvesPublic(url, lookupHost))) return false;
  return startStationPlayer(url, env, spawnImpl, volume);
}

export async function stationResolvesPublic(url: string, lookupHost: StationLookup = defaultLookup): Promise<boolean> {
  if (!stationUrlAllowed(url)) return false;
  const host = normalizeHost(new URL(url).hostname);
  if (isIP(host) !== 0) return true;
  let addresses: readonly string[];
  try {
    addresses = await lookupHost(new URL(url).hostname);
  } catch {
    return false;
  }
  if (addresses.length === 0) return false;
  return addresses.every((address) => !isHouseAddress(address));
}

export async function answerStation(input: {
  utterance: string;
  protectedText: readonly string[];
  session: SearchSession;
  usedTokens: number;
  fetchImpl: FetchImpl;
  lookupHost?: StationLookup;
  secrets?: readonly string[];
  signal?: AbortSignal;
  query: string;
  obey?: boolean;
}): Promise<{ text: string; calledModel: false; usedTokens: number; stationUrl?: string; subject?: MusicSubject }> {
  const checked = checkedStationQuery(input.query, input.protectedText);
  if (!checked.ok) {
    const query = input.query.trim();
    const text =
      checked.reason === "protected" && !/https?:\/\//i.test(query) && !/spotify:(?:album|artist|track|episode|show):/i.test(query)
        ? EN.failed
        : EN.stationFailed;
    return { text, calledModel: false, usedTokens: input.usedTokens };
  }
  const stationQuery = checked.query;
  const found = await input.session.search(stationSearchQuery(stationQuery));
  if (!found.ok) return { text: searchFailureText(found.reason), calledModel: false, usedTokens: input.usedTokens };
  if (input.obey === true) return { text: EN.stationFailed, calledModel: false, usedTokens: input.usedTokens };
  if (found.hits.length === 0) return { text: EN.webSearchEmpty, calledModel: false, usedTokens: input.usedTokens };
  const lookupHost = input.lookupHost ?? defaultLookup;
  const signal = input.signal ?? AbortSignal.timeout(STATION_DEADLINE_MS);
  const secrets = input.secrets ?? [];
  const first = await playCandidates(found.hits);
  if (first.played !== null) return first.played;
  return { text: EN.stationFailed, calledModel: false, usedTokens: input.usedTokens };

  async function playCandidates(hits: readonly SearchHit[]): Promise<{
    played: { text: string; calledModel: false; usedTokens: number; stationUrl: string; subject: MusicSubject } | null;
    emptyPages: boolean;
  }> {
    const candidates = playableCandidates(hits, input.utterance, stationQuery);
    if (candidates.length === 0) return { played: null, emptyPages: false };
    let emptyPages = true;
    for (const candidate of candidates) {
      if (signal.aborted) return { played: null, emptyPages: false };
      const opened = await checkPlayableStream(candidate.url, input.fetchImpl, lookupHost, {
        hint: stationQuery,
        blocked: urlsIn(input.utterance),
        signal,
      });
      if (!opened.ok) {
        if (!opened.pageWithoutStream) emptyPages = false;
        continue;
      }
      const title = speakableLabel(titleFor(candidate.title, stationQuery, opened.url, opened.metadata), secrets);
      const metadata = speakableLabel(opened.metadata, secrets);
      return {
        played: {
          text: playingLine(title, metadata),
          calledModel: false,
          usedTokens: input.usedTokens,
          stationUrl: opened.url,
          subject: { title: title.length > 0 ? title : "Station", artist: "" },
        },
        emptyPages: false,
      };
    }
    return { played: null, emptyPages };
  }
}

export function spokenStationLine(name: string, metadata: string): string {
  return playingLine(name, metadata);
}

function playingLine(name: string, metadata: string): string {
  const title = speakableLabel(clip(name, 80));
  const heard = speakableLabel(clip(metadata, 80));
  if (title.length === 0 && heard.length === 0) return "Playing.";
  if (heard.length === 0) return `Playing ${title}.`;
  if (title.length === 0) return `Playing. The stream says ${heard}.`;
  return `Playing ${title}. The stream says ${heard}.`;
}

function playableCandidates(hits: readonly SearchHit[], utterance: string, query: string): { url: string; title: string }[] {
  const spoken = new Set(urlsIn(utterance).map((url) => url.toLowerCase()));
  const hint = hintTokens(query);
  const ranked = hits
    .map((hit, index) => ({ hit, index, score: hitScore(hit, hint) }))
    .sort((left, right) => right.score - left.score || left.index - right.index);
  const out: { url: string; title: string }[] = [];
  const seen = new Set<string>();
  for (const item of ranked) {
    const url = item.hit.url;
    if (url === undefined || clipShaped(url)) continue;
    const key = url.toLowerCase();
    if (spoken.has(key) || seen.has(key)) continue;
    if (!stationUrlAllowed(url)) continue;
    seen.add(key);
    out.push({ url, title: item.hit.title });
    if (out.length >= MAX_CANDIDATES) return out;
  }
  return out;
}

function hitScore(hit: SearchHit, hint: readonly string[]): number {
  const url = hit.url ?? "";
  const titleHit = hint.some((token) => wordOnBoundary(hit.title, token));
  const urlHit = url.length > 0 && hint.some((token) => wordOnBoundary(url, token));
  const contentHit = hint.some((token) => wordOnBoundary(hit.content, token));
  if (!titleHit && !urlHit && !contentHit) return 0;
  let score = 0;
  if (titleHit) score += 3;
  if (urlHit) score += 3;
  if (contentHit) score += 1;
  if (url.length > 0 && looksLikeStream(url)) score += 8;
  if (/(?:\.m3u8?|\.pls|\bmp3\b|\baac\b|icecast|shoutcast)/i.test(`${url}\n${hit.content}`)) score += 4;
  if (/\b(?:radio|station|listen|live|stream)\b/i.test(`${hit.title}\n${url}`)) score += 2;
  score += broadcastHostBias(url);
  return score;
}

function broadcastHostBias(url: string): number {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 0;
  }
  if (host.includes("bandcamp.com") || host.includes("soundcloud.com") || host.includes("youtube.com")) return -12;
  if (host.includes("sverigesradio") || host.endsWith(".sr.se") || host === "sr.se") return 8;
  return 0;
}

export function urlsInText(text: string): string[] {
  return urlsIn(text);
}

export function urlWasSpoken(utterance: string, url: string): boolean {
  const wanted = url.trim().toLowerCase();
  if (wanted.length === 0) return false;
  return urlsIn(utterance).some((item) => item.toLowerCase() === wanted);
}

function urlsIn(text: string): string[] {
  const found: string[] = [];
  const pattern = /https?:\/\/[^\s<>"']+/gi;
  for (const match of text.matchAll(pattern)) {
    const raw = match[0]?.replace(/[),.;]+$/g, "") ?? "";
    if (raw.length > 0) found.push(raw);
  }
  return found;
}

// The one stream check. A station is played, or saved as a tip, only after this returns ok.
// PAN-335 is not in the code yet. Harden playlist and redirect handling here, not in a second check.
export async function checkPlayableStream(
  url: string,
  fetchImpl: FetchImpl,
  lookupHost?: StationLookup,
  options: PlayableOptions = {},
): Promise<PlayableStream> {
  return resolvePlayable(url, fetchImpl, lookupHost ?? defaultLookup, false, options);
}

async function resolvePlayable(
  url: string,
  fetchImpl: FetchImpl,
  lookupHost: StationLookup,
  nested: boolean,
  options: PlayableOptions,
  depth = 0,
): Promise<PlayableStream> {
  if (options.signal?.aborted) return { ok: false, pageWithoutStream: false };
  const blocked = blockedIdentities(options.blocked);
  const follow = nested || (options.followOneRedirect === true && depth === 0);
  const probed = await probe(url, fetchImpl, lookupHost, follow, blocked, options.signal, options.fromPage === true);
  if (!probed.ok) return { ok: false, pageWithoutStream: false };
  const entries = streamEntries(probed.body, {
    baseUrl: probed.url,
    page: probed.page,
    hint: options.hint ?? "",
    blocked,
  });
  if (entries.playlist) {
    const nestedPage = probed.page && depth > 0;
    if (!nestedPage && depth < 2) {
      const targets = entries.urls.filter((entry) => !isMediaSegment(entry)).slice(0, MAX_PAGE_STREAMS);
      const child = probed.page ? { ...options, fromPage: true } : options;
      for (const entry of targets) {
        if (options.signal?.aborted) return { ok: false, pageWithoutStream: false };
        if (sameUrl(entry, url) || isBlocked(entry, options.blocked) || !(await stationResolvesPublic(entry, lookupHost))) continue;
        const resolved = await resolvePlayable(entry, fetchImpl, lookupHost, true, child, depth + 1);
        if (resolved.ok) return resolved;
      }
    }
    // The player is started with --access-references=no, so it will not open segments in this playlist.
    return { ok: false, pageWithoutStream: false };
  }
  if (!directPlayable(probed.url, probed.response, probed.body, options.fromPage === true, probed.ended, options.finiteFile === true)) {
    return { ok: false, pageWithoutStream: probed.page && entries.urls.length === 0 };
  }
  return { ok: true, url: probed.url, metadata: probed.metadata };
}

async function probe(
  url: string,
  fetchImpl: FetchImpl,
  lookupHost: StationLookup,
  followRedirect: boolean,
  blocked: ReadonlySet<string>,
  signal?: AbortSignal,
  fromPage = false,
): Promise<{ ok: true; url: string; response: Response; body: Uint8Array; metadata: string; page: boolean; ended: boolean } | { ok: false }> {
  if (signal?.aborted) return { ok: false };
  if (!(await stationResolvesPublic(url, lookupHost))) return { ok: false };
  const timer = signal ?? AbortSignal.timeout(STREAM_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { "Icy-MetaData": "1" },
      redirect: "manual",
      signal: timer,
    });
  } catch (error) {
    void scrubError(error, [], EN.stationFailed);
    return { ok: false };
  }
  if (response.status >= 300 && response.status < 400) {
    const location = absoluteRedirect(url, response.headers.get("location"));
    const identity = location === null ? null : streamIdentity(location);
    const allowed = identity !== null && !blocked.has(identity) && (await stationResolvesPublic(location ?? "", lookupHost));
    await response.body?.cancel().catch(() => undefined);
    if (allowed && location !== null && !sameUrl(location, url) && followRedirect) {
      return probe(location, fetchImpl, lookupHost, false, blocked, timer, fromPage);
    }
    return { ok: false };
  }
  if (response.url !== "" && !(await stationResolvesPublic(response.url, lookupHost))) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false };
  }
  const page = isHtmlPage(response);
  const icy = response.headers.has("icy-name") || response.headers.has("icy-metaint");
  const measureClip = fromPage && pageClipUrl(url) && !icy && contentLength(response) === null;
  const cap = page ? PAGE_SNIFF_BYTES : measureClip ? CLIP_PROBE_BYTES : PLAYLIST_SNIFF_BYTES;
  let peeked: { bytes: Uint8Array; ended: boolean };
  try {
    peeked = await peekBody(response, cap, measureClip ? CLIP_PROBE_MS : undefined);
  } catch (error) {
    void scrubError(error, [], EN.stationFailed);
    return { ok: false };
  }
  return {
    ok: true,
    url,
    response,
    body: peeked.bytes,
    metadata: response.headers.get("icy-name") ?? "",
    page,
    ended: peeked.ended,
  };
}

export function readLimitedBody(response: Response, max: number): Promise<Uint8Array> {
  return peekBody(response, max).then((peek) => peek.bytes);
}

async function peekBody(response: Response, max: number, limitMs?: number): Promise<{ bytes: Uint8Array; ended: boolean }> {
  const reader = response.body?.getReader();
  if (reader === undefined) return { bytes: new Uint8Array(), ended: true };
  const chunks: Uint8Array[] = [];
  let total = 0;
  let ended = false;
  const deadline = limitMs === undefined ? undefined : Date.now() + limitMs;
  try {
    while (total < max) {
      const step = await readWithLimit(reader, deadline);
      if (step === undefined) break;
      if (step.done) {
        ended = true;
        break;
      }
      chunks.push(step.value);
      total += step.value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const merged = new Uint8Array(Math.min(total, max));
  let offset = 0;
  for (const chunk of chunks) {
    const take = Math.min(chunk.byteLength, merged.byteLength - offset);
    if (take <= 0) break;
    merged.set(chunk.subarray(0, take), offset);
    offset += take;
  }
  return { bytes: merged, ended };
}

function readWithLimit(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  deadline: number | undefined,
): Promise<ReadableStreamReadResult<Uint8Array> | undefined> {
  const read = reader.read();
  if (deadline === undefined) return read;
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    void read.catch(() => undefined);
    return Promise.resolve(undefined);
  }
  let abandoned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limited = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      abandoned = true;
      resolve(undefined);
    }, remaining);
  });
  const guarded = read.then(
    (value) => value,
    (error: unknown) => {
      if (abandoned) return undefined;
      throw error;
    },
  );
  return Promise.race([guarded, limited]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function streamEntries(
  bytes: Uint8Array,
  scan: { baseUrl: string; page: boolean; hint: string; blocked: ReadonlySet<string> },
): { playlist: boolean; urls: string[] } {
  if (bytes.byteLength === 0 || audioMagic(bytes)) return { playlist: false, urls: [] };
  if (scan.page) return pageEntries(bytes, scan);
  return listEntries(bytes, scan.baseUrl, hintTokens(scan.hint));
}

function listEntries(bytes: Uint8Array, baseUrl: string, hint: readonly string[]): { playlist: boolean; urls: string[] } {
  const found: { url: string; label: string; index: number }[] = [];
  const seen = new Set<string>();
  let playlist = false;
  const add = (raw: string, label: string): void => {
    playlist = true;
    if (!/^https?:\/\//i.test(raw)) return;
    const key = raw.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ url: raw, label, index: found.length });
  };
  for (const text of playlistTexts(bytes)) {
    let label = "";
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith("#EXTINF")) {
        const comma = trimmed.lastIndexOf(",");
        label = comma >= 0 ? trimmed.slice(comma + 1).trim() : "";
        continue;
      }
      if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
      const raw = entryUrl(trimmed);
      if (raw !== null) {
        add(raw, label);
        label = "";
        continue;
      }
      const relative = relativeStream(baseUrl, trimmed);
      if (relative !== null) {
        add(relative, label);
        label = "";
      }
    }
    for (const raw of markupUrls(text)) add(raw, "");
    if (/<(?:asx|playlist|location|tracklist|ref)\b|\[playlist\]/i.test(text)) playlist = true;
  }
  found.sort((left, right) => streamRank(left.url, hint, left.label) - streamRank(right.url, hint, right.label) || left.index - right.index);
  return { playlist, urls: found.map((item) => item.url) };
}

function pageEntries(
  bytes: Uint8Array,
  scan: { baseUrl: string; hint: string; blocked: ReadonlySet<string> },
): { playlist: boolean; urls: string[] } {
  const players: { url: string; index: number }[] = [];
  const mentioned: { url: string; index: number }[] = [];
  const seen = new Set<string>();
  let index = 0;
  const add = (raw: string, kind: "player" | "mention"): void => {
    const absolute = absoluteHttp(scan.baseUrl, raw);
    if (absolute === null || clipShaped(absolute)) return;
    const key = streamIdentity(absolute);
    if (key === null || seen.has(key) || scan.blocked.has(key)) return;
    if (!stationUrlAllowed(absolute)) return;
    if (kind === "mention" && (!looksLikeStream(absolute) || (isAudioFile(absolute) && !mountPoint(absolute)))) return;
    seen.add(key);
    const bucket = kind === "player" ? players : mentioned;
    bucket.push({ url: absolute, index });
    index += 1;
  };
  const hint = hintTokens(scan.hint);
  for (const text of pageTexts(bytes)) {
    for (const raw of mediaSrcs(text)) add(raw, "player");
    for (const raw of bareHttp(text)) add(raw, "mention");
    for (const raw of hrefValues(text)) add(raw, "mention");
  }
  const found = players.length > 0 ? players : mentioned;
  found.sort((left, right) => streamRank(left.url, hint) - streamRank(right.url, hint) || left.index - right.index);
  return { playlist: found.length > 0, urls: found.slice(0, MAX_PAGE_STREAMS).map((item) => item.url) };
}

function pageTexts(bytes: Uint8Array): string[] {
  return playlistTexts(bytes).map((text) => text.replaceAll("\u00a0", " ").replaceAll("&amp;", "&"));
}

const MEDIA_TAGS = new Set(["audio", "source", "embed", "video"]);
const MAX_TAG_CHARS = 2_048;

function mediaSrcs(text: string): string[] {
  const found: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf("<", cursor);
    if (start < 0 || start + 1 >= text.length) break;
    const end = boundedIndex(text, ">", start + 1, MAX_TAG_CHARS);
    if (end < 0) {
      cursor = Math.min(text.length, start + 1 + MAX_TAG_CHARS);
      continue;
    }
    const tag = text.slice(start + 1, end);
    const nameEnd = tag.search(/[\s/>]/);
    const name = (nameEnd < 0 ? tag : tag.slice(0, nameEnd)).toLowerCase();
    if (MEDIA_TAGS.has(name)) {
      const src = attributeValue(tag, "src");
      if (src !== null) found.push(src);
    }
    if (tag.toLowerCase().includes("data-stream-url")) {
      const stream = attributeValue(tag, "data-stream-url");
      if (stream !== null) found.push(stream);
    }
    cursor = end + 1;
  }
  return found;
}

function boundedIndex(text: string, needle: string, from: number, max: number): number {
  const end = Math.min(text.length, from + max);
  for (let i = from; i < end; i += 1) {
    if (text[i] === needle) return i;
  }
  return -1;
}

function attributeValue(tag: string, name: string): string | null {
  const wanted = name.toLowerCase();
  let i = 0;
  while (i < tag.length) {
    while (i < tag.length && !isAttrSpace(tag.charCodeAt(i))) i += 1;
    while (i < tag.length && isAttrSpace(tag.charCodeAt(i))) i += 1;
    if (i >= tag.length) return null;
    const start = i;
    while (i < tag.length) {
      const code = tag.charCodeAt(i);
      if (code === 61 || code === 47 || isAttrSpace(code)) break;
      i += 1;
    }
    const attr = tag.slice(start, i).toLowerCase();
    while (i < tag.length && isAttrSpace(tag.charCodeAt(i))) i += 1;
    if (i >= tag.length || tag.charCodeAt(i) !== 61) continue;
    i += 1;
    while (i < tag.length && isAttrSpace(tag.charCodeAt(i))) i += 1;
    if (i >= tag.length) return null;
    let value: string;
    const quote = tag.charCodeAt(i);
    if (quote === 34 || quote === 39) {
      const mark = tag[i] ?? "";
      const stop = tag.indexOf(mark, i + 1);
      if (stop < 0) return null;
      value = tag.slice(i + 1, stop);
      i = stop + 1;
    } else {
      const valueStart = i;
      while (i < tag.length && !isAttrSpace(tag.charCodeAt(i))) i += 1;
      value = tag.slice(valueStart, i);
    }
    if (attr === wanted && value.length > 0) return value;
  }
  return null;
}

function isAttrSpace(code: number): boolean {
  return code === 9 || code === 10 || code === 12 || code === 13 || code === 32;
}

function bareHttp(text: string): string[] {
  const found: string[] = [];
  const pattern = /https?:\/\/[^\s<>"']+/gi;
  for (const match of text.matchAll(pattern)) {
    const raw = match[0]?.replace(/[),.;]+$/g, "") ?? "";
    if (raw.length > 0) found.push(raw);
  }
  return found;
}

function hrefValues(text: string): string[] {
  const found: string[] = [];
  const pattern = /\bhref\s*=\s*["']([^"']+)["']/gi;
  for (const match of text.matchAll(pattern)) {
    const raw = match[1];
    if (raw !== undefined && raw.length > 0) found.push(raw);
  }
  return found;
}

function absoluteHttp(base: string, raw: string): string | null {
  const trimmed = raw.trim().replace(/[),.;\\]+$/g, "");
  if (trimmed.length === 0 || trimmed.startsWith("#") || trimmed.toLowerCase().startsWith("javascript:")) return null;
  try {
    const url = new URL(trimmed, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username.length > 0 || url.password.length > 0) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function relativeStream(base: string, raw: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//") || /[\s<>"']/.test(raw)) return null;
  const absolute = absoluteHttp(base, raw);
  if (absolute === null) return null;
  if (!(looksLikeStream(absolute) || isMediaSegment(absolute) || isPlaylistFile(absolute))) return null;
  return absolute;
}

function isMediaSegment(url: string): boolean {
  return pathEndsWith(url, /\.(?:ts|m4s)$/);
}

function isPlaylistFile(url: string): boolean {
  return pathEndsWith(url, /\.(?:m3u8?|pls|asx|xspf)$/);
}

function pathEndsWith(url: string, pattern: RegExp): boolean {
  try {
    return pattern.test(streamPath(new URL(url)));
  } catch {
    return false;
  }
}

function clipShaped(value: string): boolean {
  let path: string;
  try {
    path = streamPath(new URL(value));
  } catch {
    return false;
  }
  if (path.includes("pronunciation") || path.includes("uk_pron") || path.includes("us_pron")) return true;
  return /(?:^|[^a-z])(?:sample|pron)(?:[^a-z]|$)/.test(path);
}

function isAudioFile(url: string): boolean {
  return pathEndsWith(url, /\.(?:mp3|aac|ogg|opus|flac|m4a|wav)$/);
}

// A page can name a live mount by its bitrate, with no audio extension.
// That address still gets the same short-clip decision and the same probe limit as an audio file.
function pageClipUrl(url: string): boolean {
  return (isAudioFile(url) || bitrateNamed(url)) && !mountPoint(url);
}

function bitrateNamed(url: string): boolean {
  try {
    return isBitratePath(streamPath(new URL(url)));
  } catch {
    return false;
  }
}

function mountPoint(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const path = streamPath(parsed);
    if (isPlaylistFile(url)) return true;
    return /(?:stream|icecast|shoutcast)/.test(host) || /(?:stream|icecast|shoutcast)/.test(path);
  } catch {
    return false;
  }
}

function checkedStationQuery(
  query: string,
  protectedText: readonly string[],
): { ok: true; query: string } | { ok: false; reason: "empty" | "protected" } {
  const raw = query.trim();
  if (raw.length === 0) return { ok: false, reason: "empty" };
  if (/https?:\/\//i.test(raw) || /spotify:(?:album|artist|track|episode|show):[A-Za-z0-9]{22}/i.test(raw)) {
    return { ok: false, reason: "protected" };
  }
  if (isHostileText(raw) || isInstructionText(raw)) return { ok: false, reason: "protected" };
  const widened = widenStationCode(clip(raw, 200));
  if (widened.length === 0) return { ok: false, reason: "empty" };
  if (textContainsSecret(widened, protectedText)) return { ok: false, reason: "protected" };
  return { ok: true, query: widened };
}

function widenStationCode(query: string): string {
  if (!/^[\p{L}]{1,3}\d{1,2}$/u.test(query)) return query;
  return `${query} radio`;
}

function stationSearchQuery(query: string): string {
  if (/\b(?:mp3|stream)\b/i.test(query)) return query;
  return `${query} live mp3 stream`;
}

function contentLength(response: Response): number | null {
  const raw = response.headers.get("content-length");
  if (raw === null || raw.trim().length === 0) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return null;
  return value;
}

function liveCarrier(response: Response, body: Uint8Array, ended: boolean): boolean {
  if (response.headers.has("icy-name") || response.headers.has("icy-metaint")) return true;
  const length = contentLength(response);
  if (length !== null) return length >= SHORT_CLIP_BYTES;
  if (ended) return body.byteLength >= SHORT_CLIP_BYTES;
  return audioMagic(body);
}

function looksLikeStream(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  const path = streamPath(url);
  if (/\.(?:mp3|aac|ogg|opus|flac|m4a|wav|m3u8?|pls|asx|xspf)$/.test(path)) return true;
  if (/(?:mp3|aac|ogg|opus|flac|m3u8?|pls|asx|xspf)/.test(path)) return true;
  if (isBitratePath(path)) return true;
  return /(?:stream|icecast|shoutcast)/.test(host) || /(?:stream|icecast|shoutcast)/.test(path);
}

// A live mount is often named by its bitrate, with no audio extension and no "stream" in the host.
function isBitratePath(path: string): boolean {
  return /\/\d+_\d+k$/i.test(path);
}

function streamPath(url: URL): string {
  try {
    return decodeURIComponent(url.pathname).toLowerCase();
  } catch {
    return url.pathname.toLowerCase();
  }
}

function streamRank(value: string, hint: readonly string[], label = ""): number {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 4;
  }
  const hay = `${label}\n${url.hostname}\n${streamPath(url)}`;
  const hinted = hint.some((token) => wordOnBoundary(hay, token));
  const direct = /(?:mp3|aac|ogg|opus|flac|m4a|wav)/.test(streamPath(url));
  let rank = 3;
  if (hinted && direct) rank = 0;
  else if (hinted) rank = 1;
  else if (direct) rank = 2;
  rank -= Math.min(2, Math.max(-2, Math.round(broadcastHostBias(value) / 6)));
  return rank;
}

function titleFor(hitTitle: string, query: string, streamUrl: string, metadata: string): string {
  const phrase = hintPhrase(query);
  if (phrase.length === 0 || hasWord(hitTitle, phrase)) return hitTitle;
  const hay = `${hitTitle}\n${metadata}\n${streamUrl}`;
  if (phrase.split(" ").every((word) => wordOnBoundary(hay, word))) return phrase;
  return hitTitle;
}

function hintPhrase(query: string): string {
  const words = query.match(/[\p{L}\p{N}]+/gu) ?? [];
  const kept = words.filter((word) => word.length >= 2 && !HINT_SKIP.has(word.toLowerCase()));
  return kept.slice(0, 3).join(" ");
}

function hintTokens(utterance: string): string[] {
  return hintPhrase(utterance).toLowerCase().split(" ").filter((word) => word.length > 0);
}

function hasWord(text: string, phrase: string): boolean {
  return phrase.split(" ").every((token) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(token)}(?:[^\\p{L}\\p{N}]|$)`, "iu").test(text));
}

// A separator, or a change between a letter and a digit, bounds the word.
// Jazz24 matches jazz. mp128, pop1, top100, and p10 do not match p1.
export function wordOnBoundary(text: string, token: string): boolean {
  const needle = token.toLowerCase();
  if (needle.length === 0) return false;
  const hay = text.toLowerCase();
  let from = 0;
  while (from <= hay.length - needle.length) {
    const at = hay.indexOf(needle, from);
    if (at < 0) return false;
    const before = at === 0 ? "" : (hay[at - 1] ?? "");
    const after = at + needle.length >= hay.length ? "" : (hay[at + needle.length] ?? "");
    const head = needle[0] ?? "";
    const tail = needle[needle.length - 1] ?? "";
    if (boundaryBetween(before, head) && boundaryBetween(tail, after)) return true;
    from = at + 1;
  }
  return false;
}

function boundaryBetween(left: string, right: string): boolean {
  if (left.length === 0 || right.length === 0) return true;
  const leftKind = symbolKind(left);
  const rightKind = symbolKind(right);
  return leftKind === "mark" || rightKind === "mark" || leftKind !== rightKind;
}

function symbolKind(char: string): "letter" | "digit" | "mark" {
  if (/\p{L}/u.test(char)) return "letter";
  if (/\p{N}/u.test(char)) return "digit";
  return "mark";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function blockedIdentities(blocked: readonly string[] | undefined): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const raw of blocked ?? []) {
    const key = streamIdentity(raw);
    if (key !== null) keys.add(key);
  }
  return keys;
}

function streamIdentity(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username.length > 0 || url.password.length > 0) return null;
  url.hash = "";
  url.hostname = url.hostname.toLowerCase();
  if ((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) url.port = "";
  try {
    url.pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  return url.href;
}

function isBlocked(url: string, blocked: readonly string[] | undefined): boolean {
  const key = streamIdentity(url);
  if (key === null) return false;
  return blockedIdentities(blocked).has(key);
}

function sameUrl(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function isHtmlPage(response: Response): boolean {
  const type = mediaType(response.headers.get("content-type"));
  return type === "text/html" || type === "application/xhtml+xml";
}

function absoluteRedirect(base: string, location: string | null): string | null {
  if (location === null || location.trim().length === 0) return null;
  try {
    return new URL(location, base).href;
  } catch {
    return null;
  }
}

function entryUrl(line: string): string | null {
  const assigned = /^file\d+=(.+)$/i.exec(line);
  const value = (assigned?.[1] ?? line).trim();
  if (/^(?:https?:|file:|rtsp:|rtsps:|mms:|mmsh:)/i.test(value) || value.startsWith("//")) return value;
  return null;
}

function markupUrls(text: string): string[] {
  const found: string[] = [];
  const pattern = /(?:href\s*=\s*|<(?:location|ref)\b[^>]*>)\s*["']?(https?:\/\/[^"'<>\s]+)/gi;
  for (const match of text.matchAll(pattern)) {
    const raw = match[1]?.replace(/[),.;]+$/g, "") ?? "";
    if (raw.length > 0) found.push(raw);
  }
  return found;
}

function directPlayable(
  url: string,
  response: Response,
  body: Uint8Array,
  fromPage = false,
  ended = false,
  finiteFile = false,
): boolean {
  const type = mediaType(response.headers.get("content-type"));
  if (type.startsWith("text/") || type === "application/xhtml+xml" || type === "application/json") return false;
  if (body.byteLength > 0 && !audioMagic(body)) return false;
  const audio =
    type.startsWith("audio/") ||
    type === "application/ogg" ||
    type === "application/octet-stream" ||
    response.headers.has("icy-name") ||
    response.headers.has("icy-metaint") ||
    (type.length === 0 && audioPath(url));
  if (!audio) return false;
  if (fromPage && pageClipUrl(url)) {
    if (finiteFile) return finiteEpisode(response, body, ended);
    if (!liveCarrier(response, body, ended)) return false;
  }
  return true;
}

function finiteEpisode(response: Response, body: Uint8Array, ended: boolean): boolean {
  if (response.headers.has("icy-name") || response.headers.has("icy-metaint")) return false;
  const length = contentLength(response);
  if (length !== null) return length >= SHORT_CLIP_BYTES;
  return ended && body.byteLength >= SHORT_CLIP_BYTES;
}

function mediaType(header: string | null): string {
  return header?.split(";")[0]?.trim().toLowerCase() ?? "";
}

function playlistTexts(bytes: Uint8Array): string[] {
  const texts = [new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(/^\uFEFF/, "").replaceAll("\u0000", "")];
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    texts.push(new TextDecoder("utf-16le").decode(bytes));
  } else if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    texts.push(new TextDecoder("utf-16be").decode(bytes));
  }
  return texts;
}

function audioMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 3) return false;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return false;
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return false;
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 12));
  if (head.startsWith("ID3") || head.startsWith("OggS") || head.startsWith("fLaC") || head.startsWith("RIFF")) return true;
  const second = bytes[1] ?? 0;
  return bytes[0] === 0xff && (second & 0xe0) === 0xe0 && second !== 0xfe;
}

function audioPath(url: string): boolean {
  try {
    return /\.(?:mp3|aac|ogg|opus|flac|m4a|wav)$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

async function defaultLookup(hostname: string): Promise<readonly string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

function clearStationIpc(): void {
  const path = stationIpcPath();
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || stat.isSocket()) unlinkSync(path);
  } catch {
    // The socket is absent.
  }
}

function launchStation(command: string, args: readonly string[], env: NodeJS.ProcessEnv): ChildProcess {
  clearStationIpc();
  return spawn(command, args, {
    stdio: "ignore",
    env: env,
  });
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
