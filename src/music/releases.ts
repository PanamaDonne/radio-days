import type { SearchFailure, SearchHit, SearchSession } from "../web-search.ts";
import { recordTip, type MusicEvent, type MusicLog, type MusicSubject } from "./log.ts";
import { foldText, isHostileText, plainText, textContainsSecret } from "./plain-text.ts";
import type { TasteStatement } from "./taste.ts";

const LIKE_PREFIX = "you like ";
const MAX_LABEL = 80;
const MAX_NAME_WORDS = 4;
const MAX_RELEASE_SEARCHES = 8;
const RELEASE_QUERY = "new release";
const CATALOG_PAGE = /^(?:discography|biography|catalogue|catalog|filmography|overview|profile)$/i;

export type ReleaseWatchProfile = {
  list(): Promise<readonly TasteStatement[]>;
};

export type ReleaseWatchResult = {
  saved: MusicSubject[];
};

// Artists come from statements that are still on the profile. list() hides a removed
// statement. That tombstone is what blocked() in the taste profile refuses to learn again.
export async function watchNewReleases(input: {
  profile: ReleaseWatchProfile;
  session: SearchSession;
  log: MusicLog;
  secrets: readonly string[];
  now?: () => Date;
}): Promise<ReleaseWatchResult> {
  const now = input.now ?? (() => new Date());
  const saved: MusicSubject[] = [];
  const known = await input.log.list();
  let searches = 0;
  for (const artist of artistsToWatch(await input.profile.list(), input.secrets)) {
    if (hasOpenTip(known, artist) || searches >= MAX_RELEASE_SEARCHES) continue;
    const query = releaseQuery(artist, input.secrets);
    if (query === null) continue;
    searches += 1;
    const found = await input.session.search(query);
    if (!found.ok) {
      if (stopSearch(found.reason)) break;
      continue;
    }
    const tip = firstNewTip(found.hits, artist, known, input.secrets, now());
    if (tip === null) continue;
    const recorded = await recordTip(input.log, tip, now());
    if (!recorded.ok) continue;
    known.push(recorded.event);
    saved.push({ title: recorded.event.subject.title, artist: recorded.event.subject.artist });
  }
  return { saved };
}

export function readyTip(events: readonly MusicEvent[]): MusicSubject | null {
  const heard = new Set<string>();
  for (const event of events) {
    if (alreadyHeard(event)) heard.add(subjectKey(event.subject));
  }
  let chosen: MusicSubject | null = null;
  for (const event of events) {
    if (event.kind !== "tip") continue;
    if (heard.has(subjectKey(event.subject))) continue;
    chosen = { title: event.subject.title, artist: event.subject.artist };
  }
  return chosen;
}

export function releaseCandidate(
  hit: SearchHit,
  artist: string,
  options: { now?: Date; secrets?: readonly string[] } = {},
): MusicSubject | null {
  const secrets = options.secrets ?? [];
  const now = options.now ?? new Date();
  const name = catalogName(artist, secrets);
  if (name === null) return null;
  const page = pageTitle(plainText(hit.title));
  const content = plainText(hit.content);
  if (!hasName(page, name) || titleYearIsStale(page, now) || isInstruction(page)) return null;
  if (!hasReleaseCue(page, content, now)) return null;
  const work = workTitle(page, name, now) ?? quotedTitle(page, name);
  if (work === null || isCatalogPage(work) || textContainsSecret(work, secrets)) return null;
  return { title: work, artist: name };
}

function artistsToWatch(statements: readonly TasteStatement[], secrets: readonly string[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const statement of statements) {
    const name = artistName(statement, secrets);
    if (name === null) continue;
    const key = foldText(name);
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

function artistName(statement: TasteStatement, secrets: readonly string[]): string | null {
  switch (statement.dimension) {
    case "artist":
      return catalogName(nameAfterLike(statement.text), secrets);
    case "similar_artists":
    case "record_label":
    case "era":
    case "genre":
      return null;
    default: {
      const unreachable: never = statement.dimension;
      return unreachable;
    }
  }
}

function nameAfterLike(text: string): string {
  const trimmed = plainText(text);
  if (!foldText(trimmed).startsWith(LIKE_PREFIX)) return trimmed;
  return trimmed.slice(LIKE_PREFIX.length).trim();
}

function releaseQuery(artist: string, secrets: readonly string[]): string | null {
  const name = catalogName(artist, secrets);
  if (name === null) return null;
  return `${name} ${RELEASE_QUERY}`;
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

function firstNewTip(
  hits: readonly SearchHit[],
  artist: string,
  known: readonly MusicEvent[],
  secrets: readonly string[],
  now: Date,
): MusicSubject | null {
  for (const hit of hits) {
    const candidate = releaseCandidate(hit, artist, { now, secrets });
    if (candidate === null || alreadyKnown(known, candidate)) continue;
    return candidate;
  }
  return null;
}

function alreadyKnown(events: readonly MusicEvent[], tip: MusicSubject): boolean {
  const key = subjectKey(tip);
  return events.some((event) => subjectKey(event.subject) === key && countsAsHeardRelease(event));
}

function countsAsHeardRelease(event: MusicEvent): boolean {
  switch (event.kind) {
    case "play":
    case "skip":
    case "tip":
      return true;
    case "request":
      return false;
    default: {
      const unreachable: never = event.kind;
      return unreachable;
    }
  }
}

function hasOpenTip(events: readonly MusicEvent[], artist: string): boolean {
  const heard = new Set<string>();
  for (const event of events) {
    if (alreadyHeard(event)) heard.add(subjectKey(event.subject));
  }
  return events.some((event) => {
    return event.kind === "tip" && foldText(event.subject.artist) === foldText(artist) && !heard.has(subjectKey(event.subject));
  });
}

function alreadyHeard(event: MusicEvent): boolean {
  switch (event.kind) {
    case "play":
    case "skip":
      return true;
    case "request":
    case "tip":
      return false;
    default: {
      const unreachable: never = event.kind;
      return unreachable;
    }
  }
}

function hasReleaseCue(title: string, content: string, now: Date): boolean {
  if (titleYearIsRecent(title, now)) return true;
  return /(?<!\bno\s)\b(?:new release|new album|new single|new ep|out now)\b/i.test(`${title}\n${content}`);
}

function titleYearIsStale(title: string, now: Date): boolean {
  const years = yearsIn(title);
  if (years.length === 0) return false;
  return !years.some((year) => yearIsRecent(year, now));
}

function titleYearIsRecent(title: string, now: Date): boolean {
  return yearsIn(title).some((year) => yearIsRecent(year, now));
}

function yearIsRecent(year: number, now: Date): boolean {
  const current = now.getUTCFullYear();
  return year >= current - 1 && year <= current + 1;
}

function yearsIn(title: string): number[] {
  const years: number[] = [];
  for (const match of title.matchAll(/\b(?:19|20)\d{2}\b/g)) {
    const year = Number(match[0]);
    if (Number.isInteger(year)) years.push(year);
  }
  return years;
}

function workTitle(page: string, artist: string, now: Date): string | null {
  const pieces = page
    .split(/\s+(?:-|–|—)\s+|\s*:\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const index = pieces.findIndex((part) => namesArtist(part, artist));
  if (index < 0) return byTitle(page, artist);
  const neighbors = [pieces[index - 1], pieces[index + 1]].filter((part): part is string => part !== undefined);
  const cleaned = neighbors
    .map((part) => ({ part, title: distinctTitle(part, artist) }))
    .filter((item): item is { part: string; title: string } => item.title !== null);
  const withCue = cleaned.find((item) => pieceHasCue(item.part, now));
  if (withCue !== undefined) return withCue.title;
  const only = cleaned.length === 1 ? cleaned[0] : undefined;
  return only === undefined ? null : only.title;
}

function byTitle(page: string, artist: string): string | null {
  const match = /^(.*?)\s+by\s+(.*)$/i.exec(page);
  if (match === null) return null;
  const left = match[1] ?? "";
  const right = match[2] ?? "";
  if (namesArtist(right, artist)) return distinctTitle(left, artist);
  return null;
}

function quotedTitle(page: string, artist: string): string | null {
  const pattern = /["“]([^"”]{1,80})["”]/g;
  for (const match of page.matchAll(pattern)) {
    const cleaned = distinctTitle(match[1] ?? "", artist);
    if (cleaned !== null) return cleaned;
  }
  return null;
}

function pieceHasCue(part: string, now: Date): boolean {
  return titleYearIsRecent(part, now) || /\b(?:album|single|ep|lp)\b/i.test(part);
}

function namesArtist(side: string, artist: string): boolean {
  const peeled = plainText(side.replace(/\s*[([][^()\]]*[)\]]/g, " "));
  const withoutRole = peeled.replace(/^(?:album|single|ep|lp|song)\s+by\s+/i, "").trim();
  return foldText(withoutRole) === foldText(artist);
}

function distinctTitle(raw: string, artist: string): string | null {
  const cleaned = cleanTitle(raw);
  if (cleaned === null || foldText(cleaned) === foldText(artist) || isCatalogPage(cleaned)) return null;
  return cleaned;
}

function cleanTitle(raw: string): string | null {
  if (isInstruction(raw) || publisher(raw)) return null;
  const quoted = /["“]([^"”]{1,80})["”]/.exec(raw);
  let title = plainText(quoted?.[1] ?? raw);
  let previous = "";
  while (title !== previous) {
    previous = title;
    title = plainText(title.replace(/\s*[([][^()\]]*[)\]]/g, " "));
  }
  title = title.replace(/^(?:new\s+)?(?:album|single|ep|lp)\s*:\s*/i, "").trim();
  if (title.length === 0 || [...title].length > MAX_LABEL) return null;
  if (isHostileText(title) || isInstruction(title) || bareCue(title) || publisher(title) || isCatalogPage(title)) return null;
  return title;
}

function pageTitle(title: string): string {
  return plainText(title.split("|")[0] ?? "");
}

function catalogName(name: string, secrets: readonly string[]): string | null {
  const trimmed = withoutTrailingStop(plainText(name));
  if (!isArtistName(trimmed)) return null;
  if (foldText(trimmed).startsWith(LIKE_PREFIX)) return null;
  if (isHostileText(trimmed) || isInstruction(trimmed) || textContainsSecret(trimmed, secrets)) return null;
  return trimmed;
}

function withoutTrailingStop(value: string): string {
  return value.replace(/\.+$/u, "").trim();
}

function isArtistName(value: string): boolean {
  if (value.length === 0 || [...value].length > MAX_LABEL) return false;
  const words = value.split(" ");
  if (words.length > MAX_NAME_WORDS) return false;
  return words.every(isNameWord);
}

function isNameWord(word: string): boolean {
  if (word === "&") return true;
  if (word === "AND" || /^(?:or|not)$/i.test(word)) return false;
  return /^[\p{L}\p{N}]+(?:['’.\-/][\p{L}\p{N}]+)*[,!.]?$/u.test(word);
}

function hasName(text: string, name: string): boolean {
  const haystack = foldText(text);
  const needle = foldText(name);
  let from = 0;
  while (from <= haystack.length) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return false;
    const before = at === 0 || !isNameChar(haystack[at - 1] ?? "");
    const afterAt = at + needle.length;
    const after = afterAt >= haystack.length || !isNameChar(haystack[afterAt] ?? "");
    if (before && after) return true;
    from = at + 1;
  }
  return false;
}

function isNameChar(char: string): boolean {
  return /[\p{L}\p{N}]/u.test(char);
}

function publisher(value: string): boolean {
  return /\b(?:youtube|wikipedia|spotify|pitchfork|bandcamp|soundcloud|discogs|allmusic|reddit|musicbrainz|stereogum|google play|apple music)\b/i.test(
    value,
  );
}

function isCatalogPage(title: string): boolean {
  return CATALOG_PAGE.test(title);
}

function bareCue(title: string): boolean {
  return /^(?:album|single|ep|lp|release|new release|new album|new single|new ep|song)$/i.test(title);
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

function subjectKey(subject: MusicSubject): string {
  return `${foldText(subject.title)}\n${foldText(subject.artist)}`;
}
