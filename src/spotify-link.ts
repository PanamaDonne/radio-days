import { stationUrlAllowed } from "./admin/state.ts";
import { musicNetworkAllows, type MusicNetwork } from "./network-rule.ts";
import { foldText, isHostileText, plainText, textContainsSecret } from "./music/plain-text.ts";
import { urlsInText } from "./station.ts";
import { outboundAudioQuery, type SearchHit } from "./web-search.ts";

const NAME_LIMIT = 80;
const ID = "[A-Za-z0-9]{22}";
const CATALOG_URI = new RegExp(`^spotify:(album|artist|track):(${ID})$`);
const CATALOG_PATH = new RegExp(`^/(?:intl-[a-z]{2}(?:-[a-z]{2})?/)?(?:embed/)?(album|artist|track)/(${ID})/?$`, "i");
const SKIPPED = new Set([
  "album",
  "albums",
  "also",
  "and",
  "artist",
  "artists",
  "best",
  "can",
  "classic",
  "classics",
  "considered",
  "could",
  "decade",
  "during",
  "ever",
  "for",
  "from",
  "good",
  "greatest",
  "how",
  "into",
  "just",
  "like",
  "listen",
  "music",
  "one",
  "please",
  "play",
  "popular",
  "should",
  "some",
  "song",
  "songs",
  "spotify",
  "than",
  "that",
  "the",
  "then",
  "there",
  "this",
  "time",
  "track",
  "tracks",
  "want",
  "was",
  "well",
  "were",
  "what",
  "which",
  "who",
  "with",
  "would",
  "year",
  "years",
  "you",
  "your",
]);

export type SpotifyKind = "album" | "artist" | "track";

export type SpotifyCatalog = {
  kind: SpotifyKind;
  id: string;
  uri: string;
};

export type SpotifyChoice = {
  uri: string;
  url: string;
  kind: SpotifyKind;
  title: string;
  artist: string;
};

type Wanted = SpotifyKind | "any";

type Decade = { start: number; end: number };

export function spotifyCatalog(value: string): SpotifyCatalog | null {
  const uri = CATALOG_URI.exec(value.trim());
  if (uri !== null) return catalog(uri[1], uri[2]);
  if (!stationUrlAllowed(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  if (host !== "open.spotify.com" && host !== "play.spotify.com") return null;
  const path = CATALOG_PATH.exec(url.pathname);
  if (path === null) return null;
  return catalog(path[1]?.toLowerCase(), path[2]);
}

export function musicPathForUrl(url: string): MusicNetwork | null {
  if (musicNetworkAllows("spotify") && spotifyCatalog(url) !== null) return "spotify";
  if (musicNetworkAllows("web-radio") && stationUrlAllowed(url)) return "web-radio";
  return null;
}

export function chooseSpotifyLink(hits: readonly SearchHit[], utterance: string): SpotifyChoice | null {
  if (!musicNetworkAllows("spotify")) return null;
  const spoken = spokenLinks(utterance);
  const wanted = wantedKind(utterance);
  const decade = decadeRange(utterance);
  const tokens = nameTokens(utterance);
  const found: SpotifyChoice[] = [];
  const seen = new Set<string>();
  for (const hit of hits) {
    for (const raw of linksIn(hit)) {
      const catalog = spotifyCatalog(raw);
      if (catalog === null || musicPathForUrl(raw) !== "spotify") continue;
      const key = catalog.uri.toLowerCase();
      if (spoken.has(raw.toLowerCase()) || spoken.has(key) || seen.has(key)) continue;
      if (wanted !== "any" && catalog.kind !== wanted) continue;
      const blob = `${hit.title} ${hit.content}`;
      if (decade !== null && !textInDecade(blob, decade)) continue;
      const names = catalogNames(hit.title);
      if (!namesFit(tokens, spokenWholeName(utterance), names, blob)) continue;
      seen.add(key);
      found.push({ uri: catalog.uri, url: raw, kind: catalog.kind, title: names.title, artist: names.artist });
    }
  }
  if (wanted === "any") {
    return found.find((item) => item.kind === "album") ?? found.find((item) => item.kind === "track") ?? found[0] ?? null;
  }
  return found[0] ?? null;
}

export function safeCatalogName(value: string, secrets: readonly string[]): string {
  const cleaned = clip(plainText(value), NAME_LIMIT);
  if (cleaned.length === 0 || isHostileText(cleaned) || textContainsSecret(cleaned, secrets)) return "";
  return cleaned;
}

export function spokenAlbum(
  title: string,
  artist: string,
  secrets: readonly string[] = [],
): { title: string; artist: string; text: string } | null {
  const album = safeCatalogName(title, secrets);
  const name = safeCatalogName(artist, secrets);
  if (album.length === 0 && name.length === 0) return null;
  const text = album.length === 0 ? `Playing ${name}.` : name.length === 0 ? `Playing ${album}.` : `Playing ${album} by ${name}.`;
  if (isHostileText(text) || textContainsSecret(text, secrets)) return null;
  return { title: album, artist: name, text };
}

function catalog(kind: string | undefined, id: string | undefined): SpotifyCatalog | null {
  if ((kind !== "album" && kind !== "artist" && kind !== "track") || id === undefined) return null;
  return { kind, id, uri: `spotify:${kind}:${id}` };
}

function linksIn(hit: SearchHit): string[] {
  const text = `${hit.title} ${hit.content}`;
  const found = [...(hit.url === undefined ? [] : [hit.url]), ...urlsInText(text)];
  for (const match of text.matchAll(/spotify:(?:album|artist|track):[A-Za-z0-9]{22}/gi)) {
    const raw = match[0];
    if (raw !== undefined) found.push(raw);
  }
  return found;
}

function spokenLinks(utterance: string): Set<string> {
  const keys = new Set<string>();
  for (const url of urlsInText(utterance)) {
    keys.add(url.toLowerCase());
    const catalog = spotifyCatalog(url);
    if (catalog !== null) keys.add(catalog.uri.toLowerCase());
  }
  for (const match of utterance.matchAll(/spotify:(?:album|artist|track):[A-Za-z0-9]{22}/gi)) {
    const raw = match[0];
    if (raw !== undefined) keys.add(raw.toLowerCase());
  }
  return keys;
}

function wantedKind(utterance: string): Wanted {
  if (/\balbums?\b/i.test(utterance)) return "album";
  if (/\b(?:songs?|tracks?)\b/i.test(utterance)) return "track";
  if (/\bartists?\b/i.test(utterance)) return "artist";
  return "any";
}

function decadeRange(utterance: string): Decade | null {
  const match = /\b((?:19|20)?\d0)s\b/i.exec(utterance);
  const raw = match?.[1];
  if (raw === undefined) return null;
  const start = decadeStart(raw);
  if (start === null) return null;
  return { start, end: start + 9 };
}

function decadeStart(raw: string): number | null {
  if (/^(?:19|20)\d0$/.test(raw)) return Number(raw);
  if (!/^\d0$/.test(raw)) return null;
  const two = Number(raw);
  return two <= 20 ? 2000 + two : 1900 + two;
}

function textInDecade(text: string, decade: Decade): boolean {
  for (const match of text.matchAll(/\b((?:19|20)\d{2})\b/g)) {
    const year = Number(match[1]);
    if (year >= decade.start && year <= decade.end) return true;
  }
  const short = String(decade.start).slice(2);
  if (new RegExp(`\\b${short}s\\b`, "i").test(text)) return true;
  return new RegExp(`\\b${decade.start}s\\b`, "i").test(text);
}

const COMMAND_WORDS = new Set(["album", "albums", "artist", "artists", "on", "play", "please", "song", "songs", "spotify", "track", "tracks"]);

function nameTokens(utterance: string): string[] {
  const tokens: string[] = [];
  for (const word of spokenWords(utterance)) {
    if (word.length < 3 || SKIPPED.has(word) || /^\d/.test(word)) continue;
    tokens.push(word);
  }
  return [...new Set(tokens)];
}

function spokenWholeName(utterance: string): string {
  return spokenWords(utterance)
    .filter((word) => !COMMAND_WORDS.has(word))
    .join(" ");
}

function spokenWords(utterance: string): string[] {
  const audio = outboundAudioQuery(utterance, []);
  const source = audio.ok ? audio.query : utterance;
  return foldText(source).match(/[\p{L}\p{N}]+/gu) ?? [];
}

function namesFit(
  tokens: readonly string[],
  whole: string,
  names: { title: string; artist: string },
  blob: string,
): boolean {
  if (tokens.length > 0) return tokens.every((token) => hasWord(foldText(blob), token));
  if (whole.length === 0) return false;
  const title = foldText(names.title);
  const artist = foldText(names.artist);
  return title === whole || artist === whole;
}

function hasWord(foldedHaystack: string, token: string): boolean {
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(token)}(?:[^\\p{L}\\p{N}]|$)`, "u").test(foldedHaystack);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function catalogNames(title: string): { title: string; artist: string } {
  const cleaned = plainText(title)
    .replace(/\s+\|\s+Spotify$/i, "")
    .replace(/\s+\(\d{4}\)$/g, "")
    .trim();
  const albumBy = /^(.*?)\s+-\s+Album by\s+(.+)$/i.exec(cleaned);
  if (albumBy?.[1] !== undefined && albumBy[2] !== undefined) {
    return { title: plainText(albumBy[1]), artist: plainText(albumBy[2]) };
  }
  const by = /^(.*?)\s+by\s+(.+)$/i.exec(cleaned);
  if (by?.[1] !== undefined && by[2] !== undefined) return { title: plainText(by[1]), artist: plainText(by[2]) };
  return { title: cleaned, artist: "" };
}

function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  return value.slice(0, max).trim();
}
