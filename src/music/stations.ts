import { checkPlayableStream, type StationLookup } from "../station.ts";
import type { SearchFailure, SearchHit, SearchSession } from "../web-search.ts";
import { recordTip, type MusicEvent, type MusicLog, type MusicSubject } from "./log.ts";
import {
  TASTE_DIMENSIONS,
  blocked,
  cleanTasteText,
  majorRecordLabel,
  tasteBasis,
  tasteBasisPrefix,
  type TasteDimension,
  type TasteProfile,
  type TasteStatement,
  type TasteTombstone,
} from "./taste.ts";

const LIKE_PREFIX = "you like ";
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
    if (searches >= MAX_SEARCHES || hasOpenTip(known, cue)) continue;
    searches += 1;
    const found = await input.session.search(`${cue} web radio`);
    if (!found.ok) {
      if (stopSearch(found.reason)) break;
      continue;
    }
    const tip = await firstStation(found.hits, cue, known, tombstones, input, now);
    if (tip === null) continue;
    known.push(tip);
    saved.push({ title: tip.subject.title, artist: tip.subject.artist });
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
    if (cue === null || cueRemoved(tombstones, statement.dimension, statement.text, cue)) continue;
    const key = fold(cue);
    if (seen.has(key)) continue;
    seen.add(key);
    cues.push(cue);
  }
  return cues;
}

function cueFrom(statement: TasteStatement, secrets: readonly string[]): string | null {
  switch (statement.dimension) {
    case "record_label":
      return plainCue(statement.label ?? "", secrets);
    case "artist":
    case "genre":
    case "era":
    case "similar_artists":
      return plainCue(nameAfterLike(statement.text), secrets);
    default: {
      const unreachable: never = statement.dimension;
      return unreachable;
    }
  }
}

function plainCue(value: string, secrets: readonly string[]): string | null {
  const cleaned = cleanTasteText(value, secrets);
  if (cleaned === null || isInstruction(cleaned) || majorRecordLabel(cleaned)) return null;
  const words = cleaned.split(" ");
  if (words.length === 0 || words.length > MAX_CUE_WORDS || !words.every(isCueWord)) return null;
  return cleaned;
}

function nameAfterLike(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, " ");
  if (!fold(trimmed).startsWith(LIKE_PREFIX)) return "";
  return trimmed.slice(LIKE_PREFIX.length).trim();
}

function isCueWord(word: string): boolean {
  if (word === "&") return true;
  if (/^(?:or|not|and)$/i.test(word)) return false;
  return /^[\p{L}\p{N}]+(?:['’.\-/][\p{L}\p{N}]+)*$/u.test(word);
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
    const title = pageTitle(hit.title);
    if (isInstruction(title)) continue;
    const name = stationTitle(title, input.secrets);
    if (name === null || tiedToRemoved(tombstones, name) || knownStation(known, name)) continue;
    for (const url of addresses(hit)) {
      if (checks >= MAX_STREAM_CHECKS) return null;
      checks += 1;
      const opened = await openStream(url, input.fetchImpl, input.lookupHost);
      if (!opened.ok) continue;
      const recorded = await recordTip(input.log, { title: name, artist: cue }, now());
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

function cueRemoved(tombstones: readonly TasteTombstone[], dimension: TasteDimension, text: string, cue: string): boolean {
  const claims = dismissed(tombstones);
  const basis = tasteBasis(dimension, cue);
  return blocked(claims, { basis, text }) || blocked(claims, { basis, text: `You like ${cue}` });
}

function dismissed(tombstones: readonly TasteTombstone[]): { text: string; basis: string | null; dismissed: true }[] {
  return tombstones.map((item) => ({ text: item.text, basis: item.basis, dismissed: true }));
}

function tiedToRemoved(tombstones: readonly TasteTombstone[], name: string): boolean {
  const claims = dismissed(tombstones);
  if (name.trim().length === 0) return false;
  for (const dimension of TASTE_DIMENSIONS) {
    const basis = tasteBasis(dimension, name);
    if (blocked(claims, { basis, text: name })) return true;
    if (blocked(claims, { basis, text: `You like ${name}` })) return true;
  }
  for (const claim of claims) {
    if (!blocked(claims, { basis: claim.basis ?? tasteBasis("artist", name), text: claim.text })) continue;
    for (const subject of subjectsOf(claim)) {
      if (mentions(name, subject)) return true;
    }
  }
  return false;
}

function subjectsOf(claim: TasteTombstone): string[] {
  const subjects: string[] = [];
  const fromBasis = basisLabel(claim.basis);
  if (fromBasis !== null) subjects.push(fromBasis);
  const fromText = nameAfterLike(claim.text);
  if (fromText.length > 0) subjects.push(fromText);
  return subjects;
}

function basisLabel(basis: string | null): string | null {
  if (basis === null) return null;
  for (const dimension of TASTE_DIMENSIONS) {
    const prefix = tasteBasisPrefix(dimension);
    if (!basis.startsWith(prefix)) continue;
    const label = basis.slice(prefix.length).trim();
    if (label.length < 2) return null;
    return label;
  }
  return null;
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
  return fold(value).split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 0);
}

function knownStation(events: readonly MusicEvent[], title: string): boolean {
  const key = fold(title);
  return events.some((event) => event.kind !== "request" && fold(event.subject.title) === key);
}

function hasOpenTip(events: readonly MusicEvent[], cue: string): boolean {
  const heard = new Set<string>();
  for (const event of events) {
    if (event.kind === "play" || event.kind === "skip") heard.add(subjectKey(event.subject));
  }
  const artist = fold(cue);
  return events.some((event) => event.kind === "tip" && fold(event.subject.artist) === artist && !heard.has(subjectKey(event.subject)));
}

function subjectKey(subject: MusicSubject): string {
  return `${fold(subject.title)}\n${fold(subject.artist)}`;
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
  const lower = fold(value);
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

function fold(value: string): string {
  return value.toLocaleLowerCase("en-US");
}
