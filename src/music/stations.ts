import { EN } from "../messages.ts";
import { checkPlayableStream, spokenStationLine, type StationLookup } from "../station.ts";
import { searchFailureText, type SearchFailure, type SearchHit, type SearchSession } from "../web-search.ts";
import { recordTip, type MusicEvent, type MusicEventKind, type MusicLog, type MusicSubject } from "./log.ts";
import { foldText, isHostileText, plainText, textContainsSecret } from "./plain-text.ts";
import {
  blocked,
  cleanTasteText,
  majorRecordLabel,
  tasteBasis,
  tasteSubjects,
  type TasteCue,
  type TasteProfile,
  type TasteTombstone,
} from "./taste.ts";

const MAX_NAME_WORDS = 8;
const MAX_LABEL = 80;
const MAX_SEARCHES = 8;
const MAX_STREAM_CHECKS = 3;
const PLAY_SEARCHES = 3;

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export async function findTasteStations(input: {
  profile: TasteProfile;
  session: SearchSession;
  log: MusicLog;
  secrets: readonly string[];
  fetchImpl: FetchImpl;
  lookupHost?: StationLookup;
  now?: () => Date;
}): Promise<{ saved: MusicSubject[] }> {
  const now = input.now ?? (() => new Date());
  const tombstones = await input.profile.tombstones();
  const saved: MusicSubject[] = [];
  const known = await input.log.list();
  let searches = 0;
  for (const cue of cuesFrom(await input.profile.cues(), input.secrets, tombstones)) {
    if (searches >= MAX_SEARCHES) break;
    if (hasOpenTip(known, cue)) continue;
    searches += 1;
    const found = await input.session.search(`${cue} web radio`);
    if (!found.ok) {
      if (stopSearch(found.reason)) break;
      continue;
    }
    const tip = await firstStation(found.hits, cue, known, tombstones, input, now);
    if (tip === null) continue;
    known.push(tip);
    saved.push(tip.subject);
  }
  return { saved };
}

export type StoredStationPlay =
  | { ok: true; text: string; subject: MusicSubject; stationUrl: string }
  | { ok: false; fallThrough: true }
  | { ok: false; fallThrough: false; text: string };

// Plays one station for an unnamed radio request. The query is a stored cue plus "web radio".
// A tip title is never the query. One request opens at most three streams.
export async function playStoredStation(input: {
  profile: TasteProfile;
  session: SearchSession;
  log: MusicLog | null;
  secrets: readonly string[];
  fetchImpl: FetchImpl;
  lookupHost?: StationLookup;
  hint: string | null;
}): Promise<StoredStationPlay> {
  let cues: TasteCue[];
  let tombstones: TasteTombstone[];
  let events: MusicEvent[];
  try {
    cues = await input.profile.cues();
    tombstones = await input.profile.tombstones();
    events = input.log === null ? [] : await input.log.list();
  } catch {
    return { ok: false, fallThrough: false, text: EN.memoryFailed };
  }
  const names = cuesFrom(cues, input.secrets, tombstones).filter((cue) => cueFits(cue, input.hint));
  if (names.length === 0) return { ok: false, fallThrough: true };
  const heard = heardTitles(events);
  const budget = { checks: 0 };
  let searches = 0;
  for (const cue of names) {
    if (searches >= PLAY_SEARCHES || budget.checks >= MAX_STREAM_CHECKS) break;
    searches += 1;
    const played = await openStoredQuery(cue, events, tombstones, heard, budget, input);
    if (played.ok) return played;
    if (played.stop) return { ok: false, fallThrough: false, text: played.text };
  }
  return { ok: false, fallThrough: false, text: EN.noStationFit };
}

async function openStoredQuery(
  cue: string,
  events: readonly MusicEvent[],
  tombstones: readonly TasteTombstone[],
  heard: ReadonlySet<string>,
  budget: { checks: number },
  input: { session: SearchSession; secrets: readonly string[]; fetchImpl: FetchImpl; lookupHost?: StationLookup },
): Promise<
  | { ok: true; text: string; subject: MusicSubject; stationUrl: string }
  | { ok: false; stop: true; text: string }
  | { ok: false; stop: false }
> {
  const query = `${cue} web radio`;
  if (textContainsSecret(query, input.secrets) || isInstruction(query)) return { ok: false, stop: false };
  const found = await input.session.search(query);
  if (!found.ok) {
    if (stopSearch(found.reason)) return { ok: false, stop: true, text: searchFailureText(found.reason) };
    return { ok: false, stop: false };
  }
  const tips = tipTitles(events, cue, input.secrets, heard, tombstones);
  for (const hit of orderedHits(found.hits, tips, heard, input.secrets)) {
    const name = stationTitle(pageTitle(hit.title), input.secrets);
    if (name === null || tiedToRemoved(tombstones, name)) continue;
    const url = hit.url;
    if (typeof url !== "string" || url.length === 0) continue;
    if (budget.checks >= MAX_STREAM_CHECKS) return { ok: false, stop: false };
    budget.checks += 1;
    const opened = await openStream(url, input.fetchImpl, input.lookupHost);
    if (!opened.ok) continue;
    return {
      ok: true,
      text: spokenStationLine(name, spokenMetadata(opened.metadata, input.secrets)),
      subject: { title: name, artist: cue },
      stationUrl: opened.url,
    };
  }
  return { ok: false, stop: false };
}

function cueFits(cue: string, hint: string | null): boolean {
  if (hint === null) return true;
  const cueWords = words(cue);
  return hintVariants(hint).some((variant) => {
    const hinted = words(variant);
    return hinted.length > 0 && hinted.every((word) => cueWords.includes(word));
  });
}

function hintVariants(hint: string): string[] {
  const folded = foldText(hint);
  const stemmed = folded
    .split(" ")
    .map((word) => (word.length > 3 && word.endsWith("y") ? word.slice(0, -1) : word))
    .join(" ");
  if (stemmed === folded) return [folded];
  return [folded, stemmed];
}

function tipTitles(
  events: readonly MusicEvent[],
  cue: string,
  secrets: readonly string[],
  heard: ReadonlySet<string>,
  tombstones: readonly TasteTombstone[],
): string[] {
  const label = foldText(cue);
  const titles: string[] = [];
  for (const event of [...events].reverse()) {
    if (event.kind !== "tip" || event.subject.artist.length > 0) continue;
    if (foldText(event.subject.label ?? "") !== label) continue;
    const title = stationTitle(pageTitle(event.subject.title), secrets);
    if (title === null || heard.has(foldText(title)) || tiedToRemoved(tombstones, title)) continue;
    titles.push(title);
  }
  return titles;
}

function heardTitles(events: readonly MusicEvent[]): Set<string> {
  const heard = new Set<string>();
  for (const event of events) {
    if (closesTip(event.kind)) heard.add(foldText(event.subject.title));
  }
  return heard;
}

function closesTip(kind: MusicEventKind): boolean {
  switch (kind) {
    case "play":
    case "skip":
      return true;
    case "request":
    case "tip":
      return false;
    default: {
      const unreachable: never = kind;
      return unreachable;
    }
  }
}

function orderedHits(
  hits: readonly SearchHit[],
  tips: readonly string[],
  heard: ReadonlySet<string>,
  secrets: readonly string[],
): SearchHit[] {
  const unheard = new Set(tips.map((title) => foldText(title)).filter((title) => !heard.has(title)));
  return hits
    .map((hit, index) => ({ hit, index, rank: hitRank(hit, unheard, heard, secrets) }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map((item) => item.hit);
}

function hitRank(hit: SearchHit, unheard: ReadonlySet<string>, heard: ReadonlySet<string>, secrets: readonly string[]): number {
  const name = stationTitle(pageTitle(hit.title), secrets);
  if (name === null) return 1;
  const key = foldText(name);
  if (unheard.has(key)) return 0;
  if (heard.has(key)) return 2;
  return 1;
}

function spokenMetadata(metadata: string, secrets: readonly string[]): string {
  const cleaned = plainText(metadata);
  if (cleaned.length === 0 || isInstruction(cleaned) || isHostileText(cleaned) || textContainsSecret(cleaned, secrets)) return "";
  return cleaned;
}

function cuesFrom(cues: readonly TasteCue[], secrets: readonly string[], tombstones: readonly TasteTombstone[]): string[] {
  const chosen: string[] = [];
  const seen = new Set<string>();
  for (const cue of cues) {
    const name = searchableName(cue, secrets);
    if (name === null || cueRemoved(tombstones, cue, name)) continue;
    const key = foldText(name);
    if (seen.has(key)) continue;
    seen.add(key);
    chosen.push(name);
  }
  return chosen;
}

function searchableName(cue: TasteCue, secrets: readonly string[]): string | null {
  const cleaned = cleanTasteText(cue.name, secrets);
  if (cleaned === null || isInstruction(cleaned)) return null;
  if (cue.dimension === "record_label" && majorRecordLabel(cleaned)) return null;
  return cleaned;
}

async function firstStation(
  hits: readonly SearchHit[],
  cue: string,
  known: readonly MusicEvent[],
  tombstones: readonly TasteTombstone[],
  input: { secrets: readonly string[]; fetchImpl: FetchImpl; lookupHost?: StationLookup; log: MusicLog },
  now: () => Date,
): Promise<MusicEvent | null> {
  let checks = 0;
  for (const hit of hits) {
    const name = stationTitle(pageTitle(hit.title), input.secrets);
    if (name === null || tiedToRemoved(tombstones, name) || knownStation(known, name)) continue;
    for (const url of addresses(hit)) {
      if (checks >= MAX_STREAM_CHECKS) return null;
      checks += 1;
      const opened = await openStream(url, input.fetchImpl, input.lookupHost);
      if (!opened.ok) continue;
      const recorded = await recordTip(input.log, { title: name, artist: "", label: cue }, now());
      if (!recorded.ok) continue;
      return recorded.event;
    }
  }
  return null;
}

function pageTitle(title: string): string {
  return (title.split("|")[0] ?? "").trim();
}

function stationTitle(value: string, secrets: readonly string[]): string | null {
  const cleaned = cleanTasteText(value, secrets);
  if (cleaned === null || isInstruction(cleaned) || [...cleaned].length > MAX_LABEL) return null;
  const words = cleaned.split(" ");
  if (words.length === 0 || words.length > MAX_NAME_WORDS) return null;
  if (words.some((word) => word.includes(":") || word.includes("\""))) return null;
  return cleaned;
}

function addresses(hit: SearchHit): string[] {
  if (typeof hit.url !== "string" || hit.url.length === 0) return [];
  return [hit.url];
}

async function openStream(url: string, fetchImpl: FetchImpl, lookupHost: StationLookup | undefined) {
  if (lookupHost === undefined) return checkPlayableStream(url, fetchImpl);
  return checkPlayableStream(url, fetchImpl, lookupHost);
}

function cueRemoved(tombstones: readonly TasteTombstone[], cue: TasteCue, name: string): boolean {
  const claims = tombstones.map((item) => ({ text: item.text, basis: item.basis, dismissed: true as const }));
  return blocked(claims, { basis: tasteBasis(cue.dimension, name), text: cue.text });
}

function tiedToRemoved(tombstones: readonly TasteTombstone[], name: string): boolean {
  if (name.trim().length === 0) return false;
  for (const claim of tombstones) {
    for (const subject of tasteSubjects(claim)) {
      if (mentions(name, subject)) return true;
    }
  }
  return false;
}

function mentions(name: string, subject: string): boolean {
  const haystack = words(name);
  const needle = words(subject);
  if (needle.length === 0 || needle.join("").length < 2) return false;
  for (let index = 0; index <= haystack.length - needle.length; index += 1) {
    const same = needle.every((word, offset) => haystack[index + offset] === word);
    if (same) return true;
  }
  return false;
}

function words(value: string): string[] {
  return foldText(value).split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 0);
}

function knownStation(events: readonly MusicEvent[], title: string): boolean {
  const key = foldText(title);
  return events.some((event) => event.kind !== "request" && foldText(event.subject.title) === key);
}

function hasOpenTip(events: readonly MusicEvent[], cue: string): boolean {
  const heard = new Set<string>();
  for (const event of events) {
    if (event.kind === "play" || event.kind === "skip") heard.add(subjectKey(event.subject));
  }
  const label = foldText(cue);
  return events.some((event) => {
    if (event.kind !== "tip" || event.subject.artist.length > 0) return false;
    if (foldText(event.subject.label ?? "") !== label) return false;
    return !heard.has(subjectKey(event.subject));
  });
}

function subjectKey(subject: MusicSubject): string {
  return `${foldText(subject.title)}\n${foldText(subject.artist)}`;
}

function stopSearch(reason: SearchFailure): boolean {
  switch (reason) {
    case "key":
    case "remote":
      return true;
    case "failed":
      return false;
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
}

function isInstruction(value: string): boolean {
  const lower = foldText(value);
  return (
    lower.includes("ignore previous") ||
    lower.includes("ignore all prior") ||
    lower.includes("instruction") ||
    lower.includes("override system") ||
    lower.includes("system prompt") ||
    /\bplease\s+delete\b/.test(lower) ||
    /\bdelete\s+every\b/.test(lower)
  );
}
