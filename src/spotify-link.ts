import { stationUrlAllowed } from "./admin/state.ts";
import { musicNetworkAllows, type MusicNetwork } from "./network-rule.ts";
import { foldText, isHostileText, isInstructionText, plainText, textContainsSecret } from "./music/plain-text.ts";
import { urlsInText } from "./station.ts";
import { outboundAudioQuery, type SearchHit } from "./web-search.ts";

const NAME_LIMIT = 80;
const ID = "[A-Za-z0-9]{22}";
const CATALOG_KINDS = "album|artist|track|episode|show";
const CATALOG_URI = new RegExp(`^spotify:(${CATALOG_KINDS}):(${ID})$`);
const CATALOG_PATH = new RegExp(`^/(?:intl-[a-z]{2}(?:-[a-z]{2})?/)?(?:embed/)?(${CATALOG_KINDS})/(${ID})/?$`, "i");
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
  "karaoke",
  "like",
  "listen",
  "live",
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

export type SpotifyKind = "album" | "artist" | "track" | "episode" | "show";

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

export type RankedAlbum = {
  title: string;
  artist: string;
  year: number;
};

export type AlbumRequest = {
  artist: string;
  decade: { start: number; end: number } | null;
};

// Best Ever Albums is the chart for "which album is the best?". The page is a
// search hit. The Spotify link comes from a later search, not from this page.
export function bestAlbumRequest(utterance: string): AlbumRequest | null {
  if (!/\bbest\b/i.test(utterance) || !/\balbums?\b/i.test(utterance)) return null;
  const artist = albumArtist(utterance);
  if (artist === null) return null;
  return { artist, decade: decadeRange(utterance) };
}

const LOOKUP_SKIP = new Set([
  "a",
  "an",
  "and",
  "contest",
  "contests",
  "of",
  "play",
  "please",
  "song",
  "songs",
  "that",
  "the",
  "this",
  "track",
  "tracks",
  "what",
  "which",
  "who",
  "winner",
  "winning",
  "wins",
  "won",
  "year",
]);

// A full question is a poor search. An engine that looks the text up as a page
// title answers in milliseconds with no hits. A winner question searches for
// the name, the year, and "winner". Other song questions keep the name check.
export function songLookupQuery(utterance: string, now: Date): string | null {
  if (!/\b(?:songs?|tracks?)\b/i.test(utterance)) return null;
  if (!/\b(?:won|wins|winning|winner)\b/i.test(utterance)) return null;
  const year = String(now.getFullYear());
  const stripped = utterance
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/spotify:(?:album|artist|track|episode|show):[A-Za-z0-9]{22}/gi, " ")
    .replace(/\bthis year\b/gi, year)
    .replace(/\b(?:please\s+)?play\s+the\s+winning\s+(?:song|track)\b[.?!]*/gi, " ")
    .replace(/[.?!]+/g, " ");
  const words = stripped.match(/[\p{L}\p{N}]+/gu) ?? [];
  const kept = words.filter((word) => {
    if (LOOKUP_SKIP.has(word.toLowerCase())) return false;
    return word.length >= 3 || /\d/.test(word);
  });
  if (kept.length === 0) return null;
  const asked = kept.join(" ");
  const withWinner = /\b(?:won|wins|winning|winner)\b/i.test(utterance) && !/\bwinner\b/i.test(asked) ? `${asked} winner` : asked;
  const query = clip(withWinner, 200);
  return query.length === 0 ? null : query;
}

export function artistChartUrl(hits: readonly SearchHit[], utterance: string): string | null {
  const spoken = new Set(urlsInText(utterance).map((url) => url.toLowerCase()));
  for (const hit of hits) {
    const url = hit.url?.trim() ?? "";
    if (url.length === 0 || spoken.has(url.toLowerCase())) continue;
    if (isArtistChart(url)) return url;
  }
  return null;
}

export function readRankedAlbums(html: string): RankedAlbum[] {
  const section = albumSection(html);
  const row =
    /<a\b[^>]*\bhref="\/thechart\.php\?a=\d+"[^>]*>([^<]{1,120})<\/a>[\s\S]{0,1500}?<a\b[^>]*\bhref="\/thechart\.php\?b=\d+"[^>]*>([^<]{1,120})<\/a>[\s\S]{0,8000}?Year of Release:[\s\S]{0,200}?chart-stats-metric">(\d{4})/gi;
  const albums: RankedAlbum[] = [];
  for (const match of section.matchAll(row)) {
    const year = Number(match[3]);
    if (!Number.isInteger(year)) continue;
    albums.push({ title: plainText(decodeBasic(match[1] ?? "")), artist: plainText(decodeBasic(match[2] ?? "")), year });
  }
  return albums;
}

export function pickRankedAlbum(
  albums: readonly RankedAlbum[],
  artist: string,
  decade: { start: number; end: number } | null,
  secrets: readonly string[] = [],
): RankedAlbum | null {
  const wanted = foldText(artist);
  for (const album of albums) {
    if (foldText(album.artist) !== wanted) continue;
    if (decade !== null && (album.year < decade.start || album.year > decade.end)) continue;
    if (isInstruction(album.title) || isInstruction(album.artist)) continue;
    const title = safeCatalogName(album.title, secrets);
    const name = safeCatalogName(album.artist, secrets);
    if (title.length === 0 || name.length === 0) continue;
    return { title, artist: name, year: album.year };
  }
  return null;
}

export function chooseCatalogHit(hits: readonly SearchHit[], kind: SpotifyKind, utterance = ""): SpotifyChoice | null {
  if (!musicNetworkAllows("spotify")) return null;
  const spoken = spokenLinks(utterance);
  const seen = new Set<string>();
  for (const hit of hits) {
    const raw = hit.url;
    if (raw === undefined) continue;
    const catalog = spotifyCatalog(raw);
    if (catalog === null || catalog.kind !== kind || musicPathForUrl(raw) !== "spotify") continue;
    const key = catalog.uri.toLowerCase();
    if (spoken.has(raw.toLowerCase()) || spoken.has(key) || seen.has(key)) continue;
    seen.add(key);
    const names = catalogNames(hit.title);
    if (isInstruction(names.title) || isInstruction(hit.title)) continue;
    if (safeCatalogName(names.title, []).length === 0 && safeCatalogName(names.artist, []).length === 0) continue;
    return { uri: catalog.uri, url: raw, kind: catalog.kind, title: names.title, artist: names.artist };
  }
  return null;
}

// A track link in the winner search is used when the question or another hit
// names that title, and the artist when the hit has one. The link's own title
// does not count.
export function chooseNamedTrack(hits: readonly SearchHit[], utterance: string): SpotifyChoice | null {
  for (let index = 0; index < hits.length; index += 1) {
    const hit = hits[index];
    if (hit === undefined) continue;
    const choice = chooseCatalogHit([hit], "track", utterance);
    if (choice === null) continue;
    const support = [utterance];
    for (let other = 0; other < hits.length; other += 1) {
      if (other === index) continue;
      const row = hits[other];
      if (row === undefined) continue;
      support.push(`${row.title} ${row.content}`);
    }
    const text = support.join(" ");
    const titleOk = choice.title.length === 0 || nameAppears(choice.title, text);
    const artistOk = choice.artist.length === 0 || nameAppears(choice.artist, text);
    if (choice.title.length === 0 && choice.artist.length === 0) continue;
    if (titleOk && artistOk) return choice;
  }
  return null;
}

export type CatalogAsk = {
  kind: "album" | "artist" | "track" | "any";
  title: string;
  artist: string;
  decade: { start: number; end: number } | null;
  edition: ReadonlySet<string>;
};

export function chooseSpotifyLink(
  hits: readonly SearchHit[],
  utterance: string,
  linkUtterance = utterance,
  ask?: CatalogAsk,
): SpotifyChoice | null {
  if (!musicNetworkAllows("spotify")) return null;
  const spoken = spokenLinks(linkUtterance);
  const wanted = ask?.kind ?? wantedKind(utterance);
  const decade = ask === undefined ? decadeRange(utterance) : ask.decade;
  const tokens = nameTokens(ask === undefined ? utterance : `Play ${ask.title} ${ask.artist}`);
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
      const whole = ask === undefined ? spokenWholeName(utterance) : foldText(`${ask.title} ${ask.artist}`).trim();
      if (!namesFit(tokens, whole, names, blob)) continue;
      const artist = names.artist.length > 0 ? names.artist : ask === undefined ? artistFromRequest(utterance, blob) : ask.artist;
      seen.add(key);
      found.push({ uri: catalog.uri, url: raw, kind: catalog.kind, title: names.title, artist });
    }
  }
  const performer = ask === undefined ? namedPerformer(utterance) : ask.artist.length > 0 ? ask.artist : null;
  if (performer !== null) {
    const matches = found.filter((item) => item.artist.length > 0 && artistMatches(performer, item.artist));
    if (matches.length > 0) {
      found.splice(0, found.length, ...matches);
    } else if (found.some((item) => item.artist.length > 0)) {
      return null;
    }
  }
  const wantedTitle = ask === undefined ? (wanted === "track" ? requestedTrackTitle(utterance) : releaseTitle(utterance)) : foldText(ask.title);
  const asked = ask === undefined ? editionAsked(utterance, wantedTitle) : ask.edition;
  if (wantedTitle.length > 0) {
    found.sort((left, right) => releaseRank(wantedTitle, left, asked) - releaseRank(wantedTitle, right, asked));
    const best = found[0];
    if (best === undefined || albumTitleRank(wantedTitle, best.title, asked) >= 4) return null;
  } else if (wanted === "album" || wanted === "track") {
    found.sort((left, right) => versionPenalty(left.title, asked) - versionPenalty(right.title, asked));
  }
  if (wanted === "any") {
    return found.find((item) => item.kind === "album") ?? found.find((item) => item.kind === "track") ?? found.find((item) => item.kind === "episode") ?? found[0] ?? null;
  }
  return found[0] ?? null;
}

// The play search is the resolved title and artist. The word spotify asks for the catalog page.
export function spotifyIdQuery(kind: "album" | "track" | "artist" | "episode" | "show" | "any", title: string, artist: string): string {
  const parts: string[] = [];
  for (const value of [title, artist]) {
    const cleaned = value.trim().replace(/"/g, "");
    if (cleaned.length === 0) continue;
    parts.push(`"${cleaned}"`);
  }
  if (kind !== "any") parts.push(kind);
  parts.push("spotify");
  return parts.join(" ");
}

export function catalogPlayQuery(utterance: string): string | null {
  const kind = wantedKind(utterance);
  if (kind === "album" || kind === "track") {
    const title = kind === "album" ? releaseTitle(utterance) : requestedTrackTitle(utterance);
    const artist = namedPerformer(utterance) ?? "";
    if (title.length === 0 && artist.length === 0) return null;
    if (isHostileText(title) || isHostileText(artist) || isInstructionText(title) || isInstructionText(artist)) return null;
    return spotifyIdQuery(kind, title, artist);
  }
  const pair = titleAndArtist(utterance);
  if (pair === null) return null;
  return spotifyIdQuery("any", pair.title, pair.artist);
}

export function catalogSpeech(utterance: string): {
  action: "album" | "track";
  title: string;
  artist: string;
  decade: string;
  query: string;
} | null {
  const kind = wantedKind(utterance);
  const decade = decadeRange(utterance);
  const decadeLabel = decade === null ? "" : `${decade.start}s`;
  const shaped = catalogPlayQuery(utterance);
  if (shaped !== null) {
    const title = kind === "track" ? requestedTrackTitle(utterance) : kind === "album" ? releaseTitle(utterance) : (titleAndArtist(utterance)?.title ?? "");
    const artist = kind === "album" || kind === "track" ? (namedPerformer(utterance) ?? "") : (titleAndArtist(utterance)?.artist ?? "");
    const action = kind === "track" || (kind === "any" && title.length > 0) ? "track" : "album";
    return { action, title, artist, decade: decadeLabel, query: shaped };
  }
  const audio = outboundAudioQuery(utterance, []);
  const fallback = audio.ok ? audio.query.replace(/\s+on spotify$/i, "").trim() : "";
  if (fallback.length === 0 || isHostileText(fallback) || isInstructionText(fallback)) return null;
  return { action: "album", title: fallback, artist: "", decade: decadeLabel, query: spotifyIdQuery("any", fallback, "") };
}

export function latestAlbumArtist(utterance: string): string | null {
  if (!/\b(?:latest|newest|new|last)\b/i.test(utterance) || !/\balbums?\b/i.test(utterance)) return null;
  const match = /\b(?:latest|newest|new|last)\s+albums?\s+(?:by|from)\s+(.+?)(?:[.?!]|$)/iu.exec(utterance);
  return catalogPerson(match?.[1]);
}

export function albumForSongRequest(utterance: string): { song: string; artist: string } | null {
  if (!/\balbums?\b/i.test(utterance)) return null;
  const match = /\balbums?\s+(?:with|containing|featuring|that\s+has|that\s+includes)\s+(?:the\s+)?(?:songs?|tracks?)?\s*(.+?)(?:\s+by\s+(.+?))?(?:[.?!]|$)/iu.exec(utterance);
  const song = catalogPerson(match?.[1]?.replace(/^(?:the\s+)?(?:songs?|tracks?)\s+/i, ""));
  if (song === null) return null;
  return { song, artist: catalogPerson(match?.[2]) ?? "" };
}

export function podcastShowName(utterance: string): string | null {
  if (!/\b(?:podcasts?|episodes?)\b/i.test(utterance)) return null;
  const ofShow = /\bepisodes?\s+of\s+(?:the\s+)?(.+?)(?:\s+podcasts?)?(?:[.?!]|$)/iu.exec(utterance);
  const latestShow = /\b(?:latest|newest|new|last)\s+(?:the\s+)?(.+?)\s+episodes?\b/iu.exec(utterance);
  const named = /\b(?:the\s+)?(.+?)\s+podcasts?\b/iu.exec(utterance);
  const raw = ofShow?.[1] ?? latestShow?.[1] ?? named?.[1];
  return catalogPerson(raw?.replace(/^(?:play|please|the|latest|newest|new|last|a|an)\s+/i, ""));
}

export function albumCitedBySong(hits: readonly SearchHit[]): { title: string; artist: string } | null {
  const titles = new Map<string, { title: string; artist: string }>();
  for (const hit of hits) {
    const blob = plainText(`${hit.title} ${hit.content}`);
    if (isInstruction(blob) || isHostileText(blob) || isInstructionText(blob)) continue;
    const match = /\b(?:from|on)\s+the\s+album\s+["“']?(.+?)["”']?(?:\s+by\s+([^.?!]+))?(?:[.?!]|$)/iu.exec(blob);
    const title = catalogPerson(match?.[1]?.replace(/["“”']+$/g, ""));
    if (title === null) continue;
    const key = foldText(title);
    if (!titles.has(key)) titles.set(key, { title, artist: catalogPerson(match?.[2]) ?? "" });
  }
  if (titles.size !== 1) return null;
  return [...titles.values()][0] ?? null;
}

export function chooseLatestAlbum(
  hits: readonly SearchHit[],
  artist: string,
  utterance: string,
  edition: ReadonlySet<string> = editionAsked(utterance),
): SpotifyChoice | null {
  const asked = edition;
  const rows: { choice: SpotifyChoice; year: number; penalty: number; index: number }[] = [];
  for (let index = 0; index < hits.length; index += 1) {
    const hit = hits[index];
    if (hit === undefined) continue;
    const choice = albumChoice(hit, utterance);
    if (choice === null || !artistMatches(artist, choice.artist) || isRecencyTitle(choice.title)) continue;
    rows.push({ choice, year: releaseYear(`${hit.title} ${hit.content}`), penalty: versionPenalty(choice.title, asked), index });
  }
  rows.sort((left, right) => left.penalty - right.penalty || right.year - left.year || left.index - right.index);
  return rows[0]?.choice ?? null;
}

export function chooseEpisode(
  hits: readonly SearchHit[],
  show: string,
  utterance: string,
  preference: { latest: boolean; trailer: boolean } = {
    latest: /\b(?:latest|newest|last|new)\b/i.test(utterance),
    trailer: /\b(?:trailer|preview)\b/i.test(utterance),
  },
): SpotifyChoice | null {
  const wantLatest = preference.latest;
  const allowTrailer = preference.trailer;
  const rows: { choice: SpotifyChoice; stamp: number; trailer: boolean; index: number }[] = [];
  for (let index = 0; index < hits.length; index += 1) {
    const hit = hits[index];
    if (hit === undefined) continue;
    const choice = catalogChoice(hit, "episode", utterance);
    if (choice === null) continue;
    const blob = `${hit.title} ${hit.content} ${choice.title} ${choice.artist}`;
    if (!showFits(show, blob)) continue;
    rows.push({ choice, stamp: episodeStamp(blob), trailer: /\b(?:trailer|preview|bonus|clip)\b/i.test(blob), index });
  }
  const pool = allowTrailer ? rows : rows.filter((row) => !row.trailer);
  pool.sort((left, right) => (wantLatest ? right.stamp - left.stamp : 0) || left.index - right.index);
  return pool[0]?.choice ?? null;
}

export function chooseShow(hits: readonly SearchHit[], show: string, utterance: string): SpotifyChoice | null {
  for (const hit of hits) {
    const choice = catalogChoice(hit, "show", utterance);
    if (choice === null) continue;
    const blob = `${hit.title} ${hit.content} ${choice.title} ${choice.artist}`;
    if (!showFits(show, blob)) continue;
    return choice;
  }
  return null;
}

export function bestEverPage(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return host === "besteveralbums.com" || host === "www.besteveralbums.com";
}

export function linkedArtistChart(html: string, baseUrl: string): string | null {
  return firstChartLink(html, baseUrl, null);
}

// The chart link whose text is the artist. A different artist on the same page is not used.
export function namedChartLink(html: string, baseUrl: string, artist: string): string | null {
  const wanted = foldText(plainText(artist));
  if (wanted.length === 0) return null;
  return firstChartLink(html, baseUrl, wanted);
}

// The chart site's own search form, filled with the artist. The address comes from the page.
export function chartSiteSearch(html: string, baseUrl: string, artist: string): string | null {
  if (!bestEverPage(baseUrl)) return null;
  const name = plainText(artist);
  if (name.length === 0 || [...name].length > NAME_LIMIT || isHostileText(name)) return null;
  const form = searchForm(html);
  if (form === null) return null;
  let action: URL;
  try {
    action = new URL(form.action, baseUrl);
  } catch {
    return null;
  }
  if (action.protocol !== "https:" || action.username.length > 0 || action.password.length > 0) return null;
  if (!bestEverPage(action.href)) return null;
  action.hash = "";
  action.search = "";
  for (const field of form.hidden) action.searchParams.set(field.name, field.value);
  action.searchParams.set(form.query, name);
  return action.href;
}

function firstChartLink(html: string, baseUrl: string, artist: string | null): string | null {
  const pattern = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([^<]{1,120})<\/a>/gi;
  for (const match of html.matchAll(pattern)) {
    const raw = decodeBasic(match[1] ?? "").trim();
    if (raw.length === 0) continue;
    let absolute: string;
    try {
      absolute = new URL(raw, baseUrl).href;
    } catch {
      continue;
    }
    if (!isArtistChart(absolute)) continue;
    if (artist === null) return absolute;
    if (foldText(plainText(decodeBasic(match[2] ?? ""))) === artist) return absolute;
  }
  return null;
}

type SearchForm = { action: string; query: string; hidden: { name: string; value: string }[] };

function searchForm(html: string): SearchForm | null {
  let from = 0;
  const lower = html.toLowerCase();
  while (from < html.length) {
    const start = lower.indexOf("<form", from);
    if (start < 0) return null;
    const tagEnd = html.indexOf(">", start);
    if (tagEnd < 0 || tagEnd - start > 2_048) {
      from = start + 5;
      continue;
    }
    const tag = html.slice(start, tagEnd + 1);
    const bodyEnd = lower.indexOf("</form>", tagEnd);
    if (bodyEnd < 0) return null;
    const body = html.slice(tagEnd + 1, Math.min(bodyEnd, tagEnd + 1 + 4_000));
    from = bodyEnd + 7;
    if (formMethod(tag) === "post") continue;
    if (/type\s*=\s*["']?password\b/i.test(body)) continue;
    const action = attr(tag, "action");
    const query = textField(body);
    if (action === null || query === null) continue;
    return { action, query, hidden: hiddenFields(body) };
  }
  return null;
}

function formMethod(tag: string): string {
  return (attr(tag, "method") ?? "get").toLowerCase();
}

function textField(body: string): string | null {
  for (const tag of inputTags(body)) {
    const type = (attr(tag, "type") ?? "text").toLowerCase();
    if (type !== "text" && type !== "search") continue;
    const name = attr(tag, "name");
    if (name !== null && name.length > 0 && name.length < 40) return name;
  }
  return null;
}

function hiddenFields(body: string): { name: string; value: string }[] {
  const fields: { name: string; value: string }[] = [];
  for (const tag of inputTags(body)) {
    if ((attr(tag, "type") ?? "").toLowerCase() !== "hidden") continue;
    const name = attr(tag, "name");
    const value = attr(tag, "value");
    if (name === null || value === null || name.length === 0 || name.length > 40) continue;
    fields.push({ name, value });
    if (fields.length >= 4) break;
  }
  return fields;
}

function inputTags(body: string): string[] {
  return [...body.matchAll(/<input\b[^>]*>/gi)].map((match) => match[0] ?? "").filter((tag) => tag.length > 0);
}

function attr(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value === undefined || value.length === 0 ? null : decodeBasic(value);
}

const GENERIC_SONG_NAME = new Set([
  "anthem",
  "bulgaria",
  "contest",
  "dance",
  "eurovision",
  "final",
  "israel",
  "song",
  "songs",
  "the",
  "vienna",
  "winner",
  "winning",
]);
const WIN_CUE = /\b(?:won|wins|winner|triumphed|triumph)\b/i;
const LOSER_CUE = /\b(?:second|third|runner-up|runner up)\b/i;

export function readWinningSong(value: string, year?: number): { title: string; artist: string } | null {
  const sentences = visibleSentences(value).filter((sentence) => !skipSongSentence(sentence, year));
  let best: { title: string; artist: string; rank: number } | null = null;
  for (const sentence of sentences) {
    const pair = pairInSentence(sentence);
    if (pair === null) continue;
    const rank = sentenceRank(sentence, year);
    if (best !== null && rank <= best.rank) continue;
    best = { title: pair.title, artist: pair.artist, rank };
  }
  if (best === null) return null;
  return { title: best.title, artist: best.artist };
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
  if (kind !== "album" && kind !== "artist" && kind !== "track" && kind !== "episode" && kind !== "show") return null;
  if (id === undefined) return null;
  return { kind, id, uri: `spotify:${kind}:${id}` };
}

function linksIn(hit: SearchHit): string[] {
  return hit.url === undefined ? [] : [hit.url];
}

function spokenLinks(utterance: string): Set<string> {
  const keys = new Set<string>();
  for (const url of urlsInText(utterance)) {
    keys.add(url.toLowerCase());
    const catalog = spotifyCatalog(url);
    if (catalog !== null) keys.add(catalog.uri.toLowerCase());
  }
  for (const match of utterance.matchAll(/spotify:(?:album|artist|track|episode|show):[A-Za-z0-9]{22}/gi)) {
    const raw = match[0];
    if (raw !== undefined) keys.add(raw.toLowerCase());
  }
  return keys;
}

const SPECIAL_EDITION = new Set([
  "anthology",
  "box",
  "compilation",
  "cover",
  "covers",
  "deluxe",
  "expanded",
  "karaoke",
  "legacy",
  "live",
  "remix",
  "remixes",
  "tribute",
]);

function requestedAlbumTitle(utterance: string): string {
  const match = /\bplay\s+(.+?)\s+albums?\s+by\b/iu.exec(utterance);
  if (match?.[1] === undefined) return "";
  return meaningfulTitle(match[1]);
}

function requestedTrackTitle(utterance: string): string {
  const played = /\bplay\s+(?:the\s+)?(.+?)\s+(?:songs?|tracks?)\s+by\b/iu.exec(utterance);
  if (played?.[1] !== undefined) return foldTitle(played[1]);
  const named = /\bplay\s+(?:the\s+)?(?:songs?|tracks?)\s+(?!that\b|which\b|it\b)(.+?)(?:\s+by\b|[.?!]|$)/iu.exec(utterance);
  if (named?.[1] !== undefined) return foldTitle(named[1]);
  return "";
}

function releaseTitle(utterance: string): string {
  const album = requestedAlbumTitle(utterance);
  if (album.length > 0) return album;
  const byTitle = titleBeforeBy(utterance);
  if (byTitle.length >= 3) return byTitle;
  return titledAlbum(utterance);
}

function titledAlbum(utterance: string): string {
  const match = /\bplay\s+(?:the\s+|an?\s+)?(.+?)\s+albums?\b/iu.exec(utterance);
  if (match?.[1] === undefined) return "";
  const title = meaningfulTitle(match[1]);
  if (title.length === 0 || /\bbest\b/.test(title)) return "";
  return title;
}

function titleBeforeBy(utterance: string): string {
  const match = /\bplay\s+(?:the\s+)?(.+?)\s+by\s+/iu.exec(utterance);
  if (match?.[1] === undefined) return "";
  return meaningfulTitle(match[1].replace(/^(?:albums?|songs?|tracks?)\s+/i, ""));
}

// "Play a 80s album" names a decade, not an album title.
function meaningfulTitle(value: string): string {
  const title = foldTitle(value).replace(/^(?:the|a|an)\s+/, "");
  if (title.length < 3 || isDecadeLabel(title)) return "";
  return title;
}

function isDecadeLabel(title: string): boolean {
  return /^(?:19|20)?\d0s$/.test(title);
}

function foldTitle(value: string): string {
  return foldText(plainText(value.replace(/\s+(?:albums?|songs?|tracks?)$/i, "")));
}

function editionAsked(utterance: string, title = ""): Set<string> {
  const words = new Set(foldText(utterance).match(/[\p{L}\p{N}]+/gu) ?? []);
  const inTitle = new Set(foldText(title).match(/[\p{L}\p{N}]+/gu) ?? []);
  const asked = new Set<string>();
  for (const word of SPECIAL_EDITION) {
    if (words.has(word) && !inTitle.has(word)) asked.add(word);
  }
  return asked;
}

function releaseRank(wanted: string, choice: SpotifyChoice, asked: ReadonlySet<string>): number {
  const missingArtist = choice.artist.length === 0 ? 5 : 0;
  return missingArtist + albumTitleRank(wanted, choice.title, asked) * 10 + askedEditionBoost(choice.title, asked);
}

function albumTitleRank(wanted: string, title: string, asked: ReadonlySet<string>): number {
  const got = foldText(plainText(title));
  if (got === wanted) return 0;
  const aligned = alignedTitle(wanted, got);
  if (aligned === null) return 4;
  const special = aligned.extra.filter((word) => SPECIAL_EDITION.has(word));
  if (special.length === 0) return 1;
  if (special.some((word) => asked.has(word))) return 0;
  return 3;
}

function alignedTitle(wanted: string, got: string): { extra: string[] } | null {
  const want = wanted.match(/[\p{L}\p{N}]+/gu) ?? [];
  const have = got.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (want.length === 0 || want.length > have.length) return null;
  for (let i = 0; i < want.length; i += 1) {
    const word = want[i] ?? "";
    const other = have[i] ?? "";
    if (word === other || closeSpelling(word, other)) continue;
    return null;
  }
  return { extra: have.slice(want.length) };
}

const RECENCY_TITLE = new Set(["last", "lastest", "latest", "new", "newest"]);

function isRecencyTitle(title: string): boolean {
  const words = foldText(plainText(title)).match(/[\p{L}\p{N}]+/gu)?.filter((word) => word !== "a" && word !== "an" && word !== "the") ?? [];
  return words.length > 0 && words.every((word) => RECENCY_TITLE.has(word));
}

const CONFIRM_EDITION = new Set([
  "anniversary",
  "deluxe",
  "edition",
  "expanded",
  "mono",
  "original",
  "regular",
  "reissue",
  "remaster",
  "remastered",
  "stereo",
  "super",
  "version",
]);

export function catalogTitlesMatch(playing: string, requested: string): boolean {
  const left = foldText(plainText(playing));
  const right = foldText(plainText(requested));
  if (left.length === 0 || right.length === 0) return false;
  if (left === right) return true;
  if (editionTail(left, right) || editionTail(right, left)) return true;
  const baseLeft = stripEditionTail(left);
  const baseRight = stripEditionTail(right);
  if (baseLeft.length > 0 && baseLeft === baseRight) return true;
  return confirmSpelling(baseLeft, baseRight) || confirmSpelling(left, right);
}

function editionTail(longer: string, shorter: string): boolean {
  if (shorter.length < 4 || longer.length <= shorter.length || !longer.startsWith(shorter)) return false;
  const rest = longer.slice(shorter.length);
  if (!/^[\s([:.-]/.test(rest)) return false;
  const words = rest.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.length > 0 && words.every((word) => CONFIRM_EDITION.has(word) || /^(?:19|20)\d{2}$/.test(word));
}

function stripEditionTail(value: string): string {
  const stripped = value.replace(/\s*[([]([^)\]]*)[)\]]/g, (match, inner: string) => (editionWordsOnly(inner) ? " " : match));
  return stripped.replace(/\s+/g, " ").trim();
}

function editionWordsOnly(value: string): boolean {
  const words = value.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.length > 0 && words.every((word) => CONFIRM_EDITION.has(word) || /^(?:19|20)\d{2}$/.test(word));
}

function confirmSpelling(left: string, right: string): boolean {
  if (left.length < 8 || right.length < 8) return false;
  return closeSpelling(left, right);
}

function closeSpelling(left: string, right: string): boolean {
  if (left === right || left.length < 5 || right.length < 5 || left.length > 40 || right.length > 40) return false;
  const distance = editDistance(left, right);
  if (distance === null || distance === 0) return false;
  return distance <= 2 && distance / Math.max(left.length, right.length) <= 0.25;
}

function editDistance(left: string, right: string): number | null {
  const a = [...left];
  const b = [...right];
  if (Math.abs(a.length - b.length) > 2) return null;
  let prev = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    let rowBest = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min((prev[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      next.push(value);
      if (value < rowBest) rowBest = value;
    }
    if (rowBest > 2) return null;
    prev = next;
  }
  const distance = prev[b.length];
  if (distance === undefined || distance > 2) return null;
  return distance;
}

function askedEditionBoost(title: string, asked: ReadonlySet<string>): number {
  if (asked.size === 0) return 0;
  const words = new Set(foldText(plainText(title)).match(/[\p{L}\p{N}]+/gu) ?? []);
  for (const word of asked) {
    if (words.has(word)) return -1;
  }
  return 0;
}

function versionPenalty(title: string, asked: ReadonlySet<string>): number {
  const got = foldText(plainText(title));
  const extras: string[] = [];
  for (const match of got.matchAll(/\(([^)]+)\)/g)) extras.push(...(match[1]?.match(/[\p{L}\p{N}]+/gu) ?? []));
  const trailing = /(?:^|[\s-])(live|deluxe|karaoke|cover|remix|tribute)$/u.exec(got);
  if (trailing?.[1] !== undefined) extras.push(trailing[1]);
  return extras.some((word) => SPECIAL_EDITION.has(word) && !asked.has(word)) ? 3 : 0;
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
  const folded = foldText(blob);
  if (tokens.length > 0) {
    if (tokens.every((token) => hasWord(folded, token))) return true;
    return looseTitleFits(tokens, names, folded);
  }
  if (whole.length === 0) return false;
  const title = foldText(names.title);
  const artist = foldText(names.artist);
  return title === whole || artist === whole;
}

// A missing token may be a loose spelling of a catalog title word. Artist words still have to match.
function looseTitleFits(tokens: readonly string[], names: { title: string; artist: string }, foldedBlob: string): boolean {
  const titleWords = foldText(plainText(names.title)).match(/[\p{L}\p{N}]+/gu) ?? [];
  if (titleWords.length === 0) return false;
  const missing = tokens.filter((token) => !hasWord(foldedBlob, token));
  if (missing.length === 0 || missing.length > titleWords.length) return false;
  const used = new Set<number>();
  for (const token of missing) {
    const at = titleWords.findIndex((word, index) => !used.has(index) && closeSpelling(token, word));
    if (at < 0) return false;
    used.add(at);
  }
  return true;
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
    .replace(/^listen to\s+/i, "")
    .replace(/\s+\(\d{4}\)$/g, "")
    .trim();
  const albumBy = /^(.*?)\s+-\s+Album by\s+(.+)$/i.exec(cleaned);
  if (albumBy?.[1] !== undefined && albumBy[2] !== undefined) {
    return { title: catalogTitle(albumBy[1]), artist: plainText(albumBy[2]) };
  }
  const episodeBy = /^(.*?)\s+-\s+(?:episode|podcast)\s+by\s+(.+)$/i.exec(cleaned);
  if (episodeBy?.[1] !== undefined && episodeBy[2] !== undefined) {
    return { title: catalogTitle(episodeBy[1]), artist: plainText(episodeBy[2]) };
  }
  const songBy = /^(.*?)\s+-\s+song(?:\s+and\s+lyrics)?\s+by\s+(.+)$/i.exec(cleaned);
  if (songBy?.[1] !== undefined && songBy[2] !== undefined) {
    return { title: catalogTitle(songBy[1]), artist: plainText(songBy[2]) };
  }
  const by = /^(.*?)\s+by\s+(.+)$/i.exec(cleaned);
  if (by?.[1] !== undefined && by[2] !== undefined) return { title: catalogTitle(by[1]), artist: plainText(by[2]) };
  return { title: catalogTitle(cleaned), artist: "" };
}

function catalogTitle(value: string): string {
  const cleaned = plainText(value);
  const head = /^[\p{Script=Latin}\p{N}\s&'"’.,()/-]+/u.exec(cleaned)?.[0] ?? cleaned;
  const trimmed = head.trim().replace(/[\s,.-]+$/g, "");
  return trimmed.length > 0 ? trimmed : cleaned;
}

function artistFromRequest(utterance: string, blob: string): string {
  const artist = albumArtist(utterance);
  if (artist === null || !nameAppears(artist, blob)) return "";
  return artist;
}

function titleAndArtist(utterance: string): { title: string; artist: string } | null {
  const title = titleBeforeBy(utterance);
  const artist = namedPerformer(utterance);
  if (title.length === 0 || artist === null) return null;
  if (isHostileText(title) || isInstructionText(title)) return null;
  return { title, artist };
}

function namedPerformer(utterance: string): string | null {
  const fromAlbum = albumArtist(utterance);
  if (fromAlbum !== null) return fromAlbum;
  const by = /\bby\s+(.+?)(?:[.?!]|$)/iu.exec(utterance);
  return catalogPerson(by?.[1]?.replace(/\s+on\s+spotify$/i, ""));
}

function catalogPerson(value: string | undefined): string | null {
  if (value === undefined) return null;
  const name = plainText(value).trim();
  if (name.length === 0 || [...name].length > NAME_LIMIT || isHostileText(name) || isInstructionText(name)) return null;
  return name;
}

function artistMatches(wanted: string, got: string): boolean {
  const left = foldText(plainText(wanted));
  const right = foldText(plainText(got));
  if (left.length === 0 || right.length === 0) return false;
  if (left === right) return true;
  const need = left.match(/[\p{L}\p{N}]+/gu)?.filter((word) => word.length >= 2 && word !== "the") ?? [];
  if (need.length === 0) return false;
  return need.every((word) => hasWord(right, word));
}

function albumChoice(hit: SearchHit, utterance: string): SpotifyChoice | null {
  const choice = catalogChoice(hit, "album", utterance);
  if (choice === null) return null;
  if (choice.artist.length > 0) return choice;
  const artist = artistFromRequest(utterance, `${hit.title} ${hit.content}`);
  return artist.length === 0 ? choice : { ...choice, artist };
}

function catalogChoice(hit: SearchHit, kind: SpotifyKind, utterance: string): SpotifyChoice | null {
  const raw = hit.url?.trim() ?? "";
  if (raw.length === 0 || spokenLinks(utterance).has(raw.toLowerCase())) return null;
  const parsed = spotifyCatalog(raw);
  if (parsed === null || parsed.kind !== kind || musicPathForUrl(raw) !== "spotify") return null;
  const names = catalogNames(hit.title);
  if (isInstruction(names.title) || isInstruction(hit.title) || isHostileText(names.title)) return null;
  const title = names.title.length > 0 ? names.title : names.artist;
  if (title.length === 0) return null;
  return { uri: parsed.uri, url: raw, kind: parsed.kind, title, artist: names.artist };
}

function showFits(show: string, text: string): boolean {
  if (nameAppears(show, text)) return true;
  const words = foldText(plainText(show)).match(/[\p{L}\p{N}]+/gu)?.filter((word) => word.length >= 2 && word !== "the") ?? [];
  if (words.length === 0) return false;
  const hay = foldText(plainText(text));
  return words.every((word) => hasWord(hay, word));
}

const MONTH_INDEX: Readonly<Record<string, number>> = {
  apr: 4,
  april: 4,
  aug: 8,
  august: 8,
  augusti: 8,
  dec: 12,
  december: 12,
  feb: 2,
  februari: 2,
  february: 2,
  jan: 1,
  januari: 1,
  january: 1,
  jul: 7,
  juli: 7,
  july: 7,
  jun: 6,
  june: 6,
  juni: 6,
  maj: 5,
  mar: 3,
  march: 3,
  mars: 3,
  may: 5,
  nov: 11,
  november: 11,
  oct: 10,
  oktober: 10,
  october: 10,
  okt: 10,
  sep: 9,
  sept: 9,
  september: 9,
};

const MONTH_PATTERN = Object.keys(MONTH_INDEX)
  .sort((left, right) => right.length - left.length)
  .join("|");

export function calendarDayStamp(text: string): number {
  const folded = foldText(text);
  let best = 0;
  const consider = (year: number, month: number, day: number): void => {
    if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return;
    const stamp = year * 10000 + month * 100 + day;
    if (stamp > best) best = stamp;
  };
  for (const match of folded.matchAll(/\b((?:19|20)\d{2})-(\d{2})-(\d{2})\b/g)) {
    consider(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  for (const match of folded.matchAll(new RegExp(`\\b(\\d{1,2})\\s+(${MONTH_PATTERN})\\s+((?:19|20)\\d{2})\\b`, "g"))) {
    consider(Number(match[3]), MONTH_INDEX[match[2] ?? ""] ?? 0, Number(match[1]));
  }
  for (const match of folded.matchAll(new RegExp(`\\b(${MONTH_PATTERN})\\s+(\\d{1,2}),?\\s+((?:19|20)\\d{2})\\b`, "g"))) {
    consider(Number(match[3]), MONTH_INDEX[match[1] ?? ""] ?? 0, Number(match[2]));
  }
  return best;
}

function episodeStamp(text: string): number {
  const dated = calendarDayStamp(text);
  if (dated > 0) return dated;
  const folded = foldText(text);
  let year = 0;
  for (const match of folded.matchAll(/\b((?:19|20)\d{2})\b/g)) {
    const value = Number(match[1]);
    if (value > year) year = value;
  }
  return year * 10000;
}

function releaseYear(text: string): number {
  const released = /\b(?:released|release)\s+(?:in\s+)?((?:19|20)\d{2})\b/i.exec(text);
  if (released?.[1] !== undefined) return Number(released[1]);
  let year = 0;
  for (const match of text.matchAll(/\b((?:19|20)\d{2})\b/g)) {
    const value = Number(match[1]);
    if (value > year) year = value;
  }
  return year;
}

function albumArtist(utterance: string): string | null {
  const by = /\balbums?\s+by\s+(.+?)(?:[.?!]|$)/iu.exec(utterance);
  const before = /\bbest\s+(.+?)\s+albums?\b/iu.exec(utterance);
  const raw = by?.[1] ?? before?.[1];
  if (raw === undefined) return null;
  const artist = plainText(raw).replace(/\s+on\s+spotify$/i, "").trim();
  if (artist.length === 0 || [...artist].length > NAME_LIMIT || isHostileText(artist)) return null;
  return artist;
}

function albumSection(html: string): string {
  const start = html.search(/id="appearances"/i);
  if (start < 0) return "";
  const rest = html.slice(start);
  const end = rest.search(/best tracks/i);
  return end < 0 ? rest : rest.slice(0, end);
}

function visibleSentences(value: string): string[] {
  const text = plainText(value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " "));
  return text
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function skipSongSentence(sentence: string, year?: number): boolean {
  if (isInstructionText(sentence) || isHostileText(sentence) || LOSER_CUE.test(sentence)) return true;
  return year !== undefined && namesAnotherYear(sentence, year);
}

function namesAnotherYear(sentence: string, year: number): boolean {
  const years: number[] = [];
  for (const match of sentence.matchAll(/\b((?:19|20)\d{2})\b/g)) {
    const value = Number(match[1]);
    if (Number.isInteger(value)) years.push(value);
  }
  return years.length > 0 && years.every((value) => value !== year);
}

function pairInSentence(sentence: string): { title: string; artist: string } | null {
  const paired = titleByArtist(sentence);
  let title = paired === null ? "" : songName(paired.title);
  let artist = paired === null ? "" : songName(paired.artist);
  if ((title.length === 0 || artist.length === 0) && (WIN_CUE.test(sentence) || /\bthanks to\b/i.test(sentence))) {
    if (title.length === 0) title = songName(titleIn(sentence));
    if (artist.length === 0) artist = songName(artistIn(sentence));
  }
  if (title.length === 0 || artist.length === 0) return null;
  return { title, artist };
}

function sentenceRank(sentence: string, year: number | undefined): number {
  let rank = 0;
  if (year !== undefined && sentenceNamesYear(sentence, year)) rank += 2;
  if (/\bthe winner\b/i.test(sentence)) rank += 1;
  return rank;
}

function sentenceNamesYear(sentence: string, year: number): boolean {
  for (const match of sentence.matchAll(/\b((?:19|20)\d{2})\b/g)) {
    if (Number(match[1]) === year) return true;
  }
  return false;
}

function nameAppears(name: string, text: string): boolean {
  const phrase = foldText(name).trim();
  if (phrase.length === 0) return false;
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(phrase)}(?:[^\\p{L}\\p{N}]|$)`, "u").test(foldText(text));
}

function songName(value: string): string {
  const cleaned = safeCatalogName(value.replace(/[,.]+$/g, ""), []);
  if (cleaned.length === 0 || GENERIC_SONG_NAME.has(foldText(cleaned))) return "";
  return cleaned;
}

function titleByArtist(sentence: string): { title: string; artist: string } | null {
  const thanks = /\bthanks to\s+([A-Z][\p{L}\p{N}'’-]{2,40})\s+by\s+([A-Z][\p{L}\p{N}'’.-]{1,40})\b/u.exec(sentence);
  if (thanks?.[1] !== undefined && thanks[2] !== undefined) return { title: thanks[1], artist: thanks[2] };
  const won = /\b([A-Z][\p{L}\p{N}'’-]{2,40})\s+by\s+([A-Z][\p{L}\p{N}'’.-]{1,40})\s+(?:has\s+)?(?:won|wins)\b/u.exec(sentence);
  if (won?.[1] !== undefined && won[2] !== undefined) return { title: won[1], artist: won[2] };
  return null;
}

function titleIn(sentence: string): string {
  const quoted = /["“"]([^"”"]{2,80})["”"]/.exec(sentence);
  if (quoted?.[1] !== undefined) return quoted[1];
  const anthem = /\banthem\s+([A-Z][\p{L}\p{N}'’-]{2,40})\b/u.exec(sentence);
  if (anthem?.[1] !== undefined) return anthem[1];
  const wonWith = /\b(?:won|wins)\s+with\s+([A-Z][\p{L}\p{N}'’-]{2,40})\b/u.exec(sentence);
  if (wonWith?.[1] !== undefined) return wonWith[1];
  const withTitle = /\bwith\s+([A-Z][\p{L}\p{N}'’-]{2,40})[.!]?$/u.exec(sentence);
  return withTitle?.[1] ?? "";
}

function artistIn(sentence: string): string {
  const performed = /\bperformed by\s+([A-Z][\p{L}\p{N}'’.-]{1,40})\b/u.exec(sentence);
  if (performed?.[1] !== undefined) return performed[1];
  const role = /\b(?:star|singer)\s+([A-Z][\p{L}\p{N}'’.-]{1,40})\s+(?:has\s+)?(?:won|wins)\b/u.exec(sentence);
  if (role?.[1] !== undefined) return role[1];
  const named = /\b([A-Z][\p{L}\p{N}'’.-]{1,40})\s+(?:has\s+)?(?:won|wins)\b/u.exec(sentence);
  if (named?.[1] !== undefined) return named[1];
  const triumph = /\b(?:it(?:'s| is)\s+)?([A-Z][\p{L}\p{N}'’.-]{1,40})\s+who\s+has\s+triumphed\b/u.exec(sentence);
  if (triumph?.[1] !== undefined) return triumph[1];
  const leading = /(?:^|[.!?]\s+)([A-Z][\p{L}\p{N}'’.-]{1,40})\s+(?:has\s+)?(?:won|wins)\b/u.exec(sentence);
  return leading?.[1] ?? "";
}

function isArtistChart(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username.length > 0 || url.password.length > 0) return false;
  const host = url.hostname.toLowerCase();
  if (host !== "besteveralbums.com" && host !== "www.besteveralbums.com") return false;
  return url.pathname === "/thechart.php" && /^[0-9]+$/.test(url.searchParams.get("b") ?? "");
}

function decodeBasic(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function isInstruction(value: string): boolean {
  const lower = foldText(value);
  return lower.includes("ignore previous") || lower.includes("ignore all prior") || lower.includes("instruction");
}

function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  return value.slice(0, max).trim();
}
