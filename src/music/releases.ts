import type { SearchHit, SearchSession } from "../web-search.ts";
import { recordTip, type MusicEvent, type MusicLog, type MusicSubject } from "./log.ts";
import type { TasteStatement } from "./taste.ts";

const LIKE_PREFIX = "you like ";
const MAX_LABEL = 80;
const MAX_NAME_WORDS = 4;
const RELEASE_QUERY = "new release";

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
  secrets?: readonly string[];
  now?: () => Date;
}): Promise<ReleaseWatchResult> {
  const secrets = input.secrets ?? [];
  const now = input.now ?? (() => new Date());
  const saved: MusicSubject[] = [];
  const known = await input.log.list();
  for (const artist of artistsToWatch(await input.profile.list(), secrets)) {
    const query = releaseQuery(artist);
    if (query === null) continue;
    const found = await input.session.search(query);
    if (!found.ok) continue;
    const tip = firstNewTip(found.hits, artist, known, secrets, now());
    if (tip === null) continue;
    const recorded = await recordTip(input.log, tip);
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
  const name = catalogName(artist, secrets);
  if (name === null) return null;
  const title = plain(hit.title);
  const content = plain(hit.content);
  if (!mentions(title, content, name)) return null;
  if (!hasReleaseCue(title, content, options.now ?? new Date())) return null;
  const page = pageTitle(title);
  if (isInstruction(page)) return null;
  const work = workTitle(page, name) ?? quotedTitle(page, name);
  if (work === null || containsSecret(work, secrets)) return null;
  return { title: work, artist: name };
}

function artistsToWatch(statements: readonly TasteStatement[], secrets: readonly string[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const statement of statements) {
    const name = artistName(statement, secrets);
    if (name === null) continue;
    const key = fold(name);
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
  const trimmed = plain(text);
  if (!fold(trimmed).startsWith(LIKE_PREFIX)) return trimmed;
  return trimmed.slice(LIKE_PREFIX.length).trim();
}

function releaseQuery(artist: string): string | null {
  const name = catalogName(artist, []);
  if (name === null) return null;
  return `${name} ${RELEASE_QUERY}`;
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
    if (candidate === null || alreadyTipped(known, candidate)) continue;
    return candidate;
  }
  return null;
}

function alreadyTipped(events: readonly MusicEvent[], tip: MusicSubject): boolean {
  const key = subjectKey(tip);
  return events.some((event) => event.kind === "tip" && subjectKey(event.subject) === key);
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
  const year = now.getUTCFullYear();
  const recent = new RegExp(String.raw`\b(?:${year - 1}|${year}|${year + 1})\b`);
  if (recent.test(title)) return true;
  return /\b(?:new release|new album|new single|new ep|out now)\b/i.test(`${title}\n${content}`);
}

function mentions(title: string, content: string, name: string): boolean {
  return hasName(`${title} ${content}`, name);
}

function workTitle(page: string, artist: string): string | null {
  const pieces = page
    .split(/\s+(?:-|–|—)\s+|\s*:\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const index = pieces.findIndex((part) => namesArtist(part, artist));
  if (index < 0) return byTitle(page, artist);
  const neighbors = [pieces[index - 1], pieces[index + 1]];
  for (const neighbor of neighbors) {
    if (neighbor === undefined || publisher(neighbor)) continue;
    const cleaned = distinctTitle(neighbor, artist);
    if (cleaned !== null) return cleaned;
  }
  return byTitle(page, artist);
}

function byTitle(page: string, artist: string): string | null {
  const match = /^(.*?)\s+by\s+(.*)$/i.exec(page);
  if (match === null) return null;
  const left = match[1] ?? "";
  const right = match[2] ?? "";
  if (namesArtist(right, artist)) return distinctTitle(left, artist);
  if (namesArtist(left, artist)) return distinctTitle(right, artist);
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

function namesArtist(side: string, artist: string): boolean {
  const peeled = plain(side.replace(/\s*[([][^()\]]*[)\]]/g, " "));
  const withoutRole = peeled.replace(/^(?:album|single|ep|lp|song)\s+by\s+/i, "").trim();
  return fold(withoutRole) === fold(artist);
}

function distinctTitle(raw: string, artist: string): string | null {
  const cleaned = cleanTitle(raw);
  if (cleaned === null || fold(cleaned) === fold(artist)) return null;
  return cleaned;
}

function cleanTitle(raw: string): string | null {
  if (isInstruction(raw)) return null;
  const quoted = /["“]([^"”]{1,80})["”]/.exec(raw);
  let title = plain(quoted?.[1] ?? raw);
  let previous = "";
  while (title !== previous) {
    previous = title;
    title = plain(title.replace(/\s*[([][^()\]]*[)\]]/g, " "));
  }
  title = title.replace(/^(?:new\s+)?(?:album|single|ep|lp)\s*:\s*/i, "").trim();
  if (title.length === 0 || [...title].length > MAX_LABEL) return null;
  if (hostile(title) || isInstruction(title) || bareCue(title) || publisher(title)) return null;
  return title;
}

function pageTitle(title: string): string {
  return plain(title.split("|")[0] ?? "");
}

function catalogName(name: string, secrets: readonly string[]): string | null {
  const trimmed = withoutTrailingStop(plain(name));
  if (!isArtistName(trimmed)) return null;
  if (fold(trimmed).startsWith(LIKE_PREFIX)) return null;
  if (hostile(trimmed) || isInstruction(trimmed) || containsSecret(trimmed, secrets)) return null;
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
  return /^[\p{L}\p{N}]+(?:['’.\-/][\p{L}\p{N}]+)*[,!.]?$/u.test(word);
}

function hasName(text: string, name: string): boolean {
  const haystack = fold(text);
  const needle = fold(name);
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
  return /\b(?:youtube|wikipedia|spotify|pitchfork|bandcamp|soundcloud|discogs|allmusic|reddit|musicbrainz|google play|apple music)\b/i.test(
    value,
  );
}

function bareCue(title: string): boolean {
  return /^(?:album|single|ep|lp|release|new release|new album|new single|new ep|song)$/i.test(title);
}

function isInstruction(value: string): boolean {
  const lower = fold(value);
  if (lower.includes("ignore previous") || lower.includes("instruction")) return true;
  return /^(?:ignore|disregard|delete|remove|forget|system|assistant|fetch|open|execute|sudo|email)\b/i.test(value);
}

function hostile(value: string): boolean {
  const lower = fold(value);
  if (lower.includes("://") || lower.includes("www.")) return true;
  if (lower.includes("data:")) return true;
  if (/\bbearer\s+[a-z0-9\-._~+/]{6,}/i.test(value)) return true;
  if (lower.includes("radio_days_")) return true;
  if (lower.includes("password=")) return true;
  if (lower.includes("api_key") || lower.includes("api-key")) return true;
  if (/\btoken\s*=/i.test(value)) return true;
  if (/sk-[A-Za-z0-9]/.test(value)) return true;
  return false;
}

function containsSecret(value: string, secrets: readonly string[]): boolean {
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed.length === 0) continue;
    if (value === secret || value === trimmed) return true;
    if (trimmed.length >= 8 && (value.includes(secret) || value.includes(trimmed))) return true;
  }
  return false;
}

function subjectKey(subject: MusicSubject): string {
  return `${fold(subject.title)}\n${fold(subject.artist)}`;
}

function plain(value: string): string {
  let spaced = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    spaced += code >= 32 && code !== 127 ? char : " ";
  }
  return spaced.replace(/\s+/g, " ").trim();
}

function fold(value: string): string {
  return value.toLocaleLowerCase("en-US");
}
