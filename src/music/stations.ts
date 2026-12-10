import { checkPlayableStream, type StationLookup } from "../station.ts";
import type { SearchFailure, SearchHit, SearchSession } from "../web-search.ts";
import { recordTip, type MusicEvent, type MusicLog, type MusicSubject } from "./log.ts";
import { foldText } from "./plain-text.ts";
import {
  blocked,
  cleanTasteText,
  majorRecordLabel,
  tasteBasis,
  tasteSubject,
  tasteSubjects,
  type TasteProfile,
  type TasteStatement,
  type TasteTombstone,
} from "./taste.ts";

const MAX_CUE_WORDS = 4;
const MAX_NAME_WORDS = 8;
const MAX_LABEL = 80;
const MAX_SEARCHES = 8;
const MAX_STREAM_CHECKS = 3;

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
  for (const cue of cuesFrom(await input.profile.list(), input.secrets, tombstones)) {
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

function cuesFrom(
  statements: readonly TasteStatement[],
  secrets: readonly string[],
  tombstones: readonly TasteTombstone[],
): string[] {
  const cues: string[] = [];
  const seen = new Set<string>();
  for (const statement of statements) {
    const cue = cueFrom(statement, secrets);
    if (cue === null || cueRemoved(tombstones, statement, cue)) continue;
    const key = foldText(cue);
    if (seen.has(key)) continue;
    seen.add(key);
    cues.push(cue);
  }
  return cues;
}

function cueFrom(statement: TasteStatement, secrets: readonly string[]): string | null {
  const named = tasteSubject(statement);
  if (named === null) return null;
  const cleaned = cleanTasteText(named, secrets);
  if (cleaned === null || isInstruction(cleaned)) return null;
  if (statement.dimension === "record_label" && majorRecordLabel(cleaned)) return null;
  const words = cleaned.split(" ");
  if (words.length === 0 || words.length > MAX_CUE_WORDS || !words.every(isCueWord)) return null;
  return cleaned;
}

function isCueWord(word: string): boolean {
  if (word === "&" || foldText(word) === "and") return true;
  if (/^(?:or|not)$/i.test(word)) return false;
  if (word.includes(":") || word.includes("\"")) return false;
  return /^[\p{L}\p{N}]+(?:['’.\-/][\p{L}\p{N}]+)*\.?$/u.test(word);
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

function cueRemoved(tombstones: readonly TasteTombstone[], statement: TasteStatement, cue: string): boolean {
  const claims = tombstones.map((item) => ({ text: item.text, basis: item.basis, dismissed: true as const }));
  return blocked(claims, { basis: tasteBasis(statement.dimension, cue), text: statement.text });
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
