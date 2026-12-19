import { stationUrlAllowed } from "./admin/state.ts";
import { musicNetworkAllows, type MusicNetwork } from "./network-rule.ts";
import { catalogArtistsMatch } from "./music/catalog-artist.ts";
import { foldText, isHostileText, isInstructionText, plainText, textContainsSecret } from "./music/plain-text.ts";
import { urlsInText } from "./station.ts";
import type { SearchHit } from "./web-search.ts";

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

export type RankedTrack = {
  title: string;
};

export function readRankedTracks(html: string): RankedTrack[] {
  const section = trackSection(html);
  const row = /<a\b[^>]*\bhref="\/thechart\.php\?t=\d+"[^>]*>([^<]{1,160})<\/a>/gi;
  const tracks: RankedTrack[] = [];
  const seen = new Set<string>();
  for (const match of section.matchAll(row)) {
    const title = plainText(decodeBasic(match[1] ?? ""));
    const key = foldText(title);
    if (title.length === 0 || seen.has(key)) continue;
    tracks.push({ title });
  }
  return tracks;
}

export function pickRankedTrack(
  tracks: readonly RankedTrack[],
  artist: string,
  secrets: readonly string[] = [],
): { title: string; artist: string } | null {
  const name = safeCatalogName(artist, secrets);
  if (name.length === 0 || isInstruction(name)) return null;
  for (const track of tracks) {
    if (isInstruction(track.title)) continue;
    const title = safeCatalogName(track.title, secrets);
    if (title.length === 0) continue;
    return { title, artist: name };
  }
  return null;
}

export function pickRankedAlbum(
  albums: readonly RankedAlbum[],
  artist: string,
  decade: { start: number; end: number } | null,
  secrets: readonly string[] = [],
): RankedAlbum | null {
  for (const album of albums) {
    if (!catalogArtistsMatch(artist, album.artist)) continue;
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
    for (const raw of linksIn(hit)) {
      const catalog = spotifyCatalog(raw);
      if (catalog === null || catalog.kind !== kind || musicPathForUrl(raw) !== "spotify") continue;
      const key = catalog.uri.toLowerCase();
      if (spoken.has(raw.toLowerCase()) || spoken.has(key) || seen.has(key)) continue;
      seen.add(key);
      const choice = catalogChoice(hit, kind, utterance);
      if (choice === null || choice.uri !== catalog.uri) continue;
      return { ...choice, url: raw, uri: catalog.uri };
    }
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
  kind: "album" | "artist" | "track" | "episode" | "show" | "any";
  title: string;
  artist: string;
  decade: { start: number; end: number } | null;
  edition: ReadonlySet<string>;
};

export function chooseSpotifyLink(
  hits: readonly SearchHit[],
  ask: CatalogAsk,
  linkUtterance = "",
): SpotifyChoice | null {
  if (!musicNetworkAllows("spotify")) return null;
  const spoken = spokenLinks(linkUtterance);
  const wanted = ask.kind;
  const decade = ask.decade;
  const tokens = nameTokens(ask.title, ask.artist);
  const whole = foldText(`${ask.title} ${ask.artist}`).trim();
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
      if (!namesFit(tokens, whole, names, blob, linkUtterance)) continue;
      const artist = names.artist.length > 0 ? names.artist : ask.artist;
      seen.add(key);
      found.push({ uri: catalog.uri, url: raw, kind: catalog.kind, title: names.title, artist });
    }
  }
  const performer = ask.artist.length > 0 ? ask.artist : null;
  if (performer !== null) {
    const matches = found.filter((item) => item.artist.length > 0 && artistMatches(performer, item.artist));
    if (matches.length > 0) {
      const alone = matches.filter((item) => !extraPerformers(performer, item.artist));
      if (alone.length > 0) found.splice(0, found.length, ...alone);
      else if (wanted === "track" && ask.title.trim().length > 0) return null;
      else found.splice(0, found.length, ...matches);
    } else if (found.some((item) => item.artist.length > 0)) {
      return null;
    }
  }
  const wantedTitle = foldText(ask.title);
  const asked = ask.edition;
  if (wantedTitle.length > 0) {
    const singleWord = wanted === "album" && (wantedTitle.match(/[\p{L}\p{N}]+/gu) ?? []).length === 1;
    if (singleWord) {
      found.splice(
        0,
        found.length,
        ...found.filter((item) => catalogTitlesMatch(ask.title, item.title)),
      );
    }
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
export function datedAlbumTitles(text: string, decade: { start: number; end: number }): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/([^\n•]{2,80}?)\s+((?:19|20)\d{2})\s+•\s+Album/g)) {
    const year = Number(match[2]);
    if (year < decade.start || year > decade.end) continue;
    const title = discographyTitle(match[1] ?? "");
    if (title.length < 3 || found.includes(title)) continue;
    found.push(title);
  }
  return found;
}

function discographyTitle(raw: string): string {
  const tail = raw.split(/image\s+\d+/i).at(-1) ?? raw;
  const words = plainText(tail).match(/[\p{L}\p{N}'’]+/gu)?.filter((word) => word.toLowerCase() !== "image" && !/^\d+$/.test(word)) ?? [];
  return words.slice(-8).join(" ");
}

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
  edition: ReadonlySet<string> = new Set(),
): SpotifyChoice | null {
  const rows = artistAlbums(hits, artist, utterance, edition).filter(
    (row) => row.year > 0 && !compilationAlbumTitle(row.choice.title),
  );
  rows.sort((left, right) => left.penalty - right.penalty || right.year - left.year || left.index - right.index);
  return rows[0]?.choice ?? null;
}

export function chooseFirstAlbum(
  hits: readonly SearchHit[],
  artist: string,
  utterance: string,
  edition: ReadonlySet<string> = new Set(),
): SpotifyChoice | null {
  const rows = artistAlbums(hits, artist, utterance, edition);
  const dated = rows.filter((row) => row.year > 0);
  const pool = dated.length > 0 ? dated : rows;
  pool.sort((left, right) => left.year - right.year || left.penalty - right.penalty || left.index - right.index);
  return pool[0]?.choice ?? null;
}

function artistAlbums(
  hits: readonly SearchHit[],
  artist: string,
  utterance: string,
  edition: ReadonlySet<string>,
): { choice: SpotifyChoice; year: number; penalty: number; index: number }[] {
  const rows: { choice: SpotifyChoice; year: number; penalty: number; index: number }[] = [];
  for (let index = 0; index < hits.length; index += 1) {
    const hit = hits[index];
    if (hit === undefined) continue;
    const choice = albumChoice(hit, utterance, artist);
    if (choice === null || !artistMatches(artist, choice.artist) || isRecencyTitle(choice.title)) continue;
    rows.push({ choice, year: releaseYear(`${hit.title} ${hit.content}`), penalty: versionPenalty(choice.title, edition), index });
  }
  return rows;
}

export function episodeChoices(
  hits: readonly SearchHit[],
  show: string,
  utterance: string,
  preference: { latest: boolean; trailer: boolean } = { latest: false, trailer: false },
): SpotifyChoice[] {
  const wantLatest = preference.latest;
  const allowTrailer = preference.trailer;
  const rows: { choice: SpotifyChoice; stamp: number; trailer: boolean; index: number }[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < hits.length; index += 1) {
    const hit = hits[index];
    if (hit === undefined) continue;
    let choice = catalogChoice(hit, "episode", utterance, show);
    if (choice === null) {
      const direct = hit.url?.trim() ?? "";
      const catalog = spotifyCatalog(direct);
      if (catalog?.kind === "episode" && musicPathForUrl(direct) === "spotify") {
        choice = { uri: catalog.uri, url: direct, kind: "episode", title: show, artist: show };
      }
    }
    if (choice === null) continue;
    const key = choice.uri.toLowerCase();
    if (seen.has(key)) continue;
    const blob = `${hit.title} ${hit.content} ${choice.title} ${choice.artist}`;
    if (!showNameContains(show, choice.artist) && !showNameContains(show, blob)) continue;
    seen.add(key);
    rows.push({ choice, stamp: episodeStamp(blob), trailer: /\b(?:trailer|preview|bonus|clip)\b/i.test(blob), index });
  }
  const pool = allowTrailer ? rows : rows.filter((row) => !row.trailer);
  pool.sort((left, right) => (wantLatest ? right.stamp - left.stamp : 0) || left.index - right.index);
  return pool.map((row) => row.choice);
}

export function chooseEpisode(
  hits: readonly SearchHit[],
  show: string,
  utterance: string,
  preference: { latest: boolean; trailer: boolean } = { latest: false, trailer: false },
): SpotifyChoice | null {
  return episodeChoices(hits, show, utterance, preference)[0] ?? null;
}

export function chooseShow(hits: readonly SearchHit[], show: string, utterance: string): SpotifyChoice | null {
  for (const hit of hits) {
    const choice = catalogChoice(hit, "show", utterance, show);
    if (choice === null) continue;
    const blob = `${hit.title} ${hit.content}`;
    if (
      !showNameContains(show, choice.title) &&
      !showNameContains(show, choice.artist) &&
      !showNameContains(show, blob)
    ) {
      continue;
    }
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
  const name = plainText(artist);
  if (name.length === 0) return null;
  return firstChartLink(html, baseUrl, name);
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
    const label = plainText(decodeBasic(match[2] ?? ""));
    if (catalogArtistsMatch(artist, label)) return absolute;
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
  const urls: string[] = [];
  if (hit.url !== undefined && hit.url.trim().length > 0) urls.push(hit.url);
  for (const url of urlsInText(`${hit.title} ${hit.content}`)) {
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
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

function compilationAlbumTitle(title: string): boolean {
  return /\b(?:anthology|box|compilation|cover|covers|deluxe|expanded|karaoke|legacy|live|remix|remixes|tribute)\b/i.test(
    plainText(title),
  );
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
  "compilation",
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
  return false;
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

function textInDecade(text: string, decade: Decade): boolean {
  for (const match of text.matchAll(/\b((?:19|20)\d{2})\b/g)) {
    const year = Number(match[1]);
    if (year >= decade.start && year <= decade.end) return true;
  }
  const short = String(decade.start).slice(2);
  if (new RegExp(`\\b${short}s\\b`, "i").test(text)) return true;
  return new RegExp(`\\b${decade.start}s\\b`, "i").test(text);
}

function nameTokens(title: string, artist: string): string[] {
  const tokens: string[] = [];
  for (const word of foldText(`${title} ${artist}`).match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (word.length < 3 || SKIPPED.has(word) || /^\d/.test(word)) continue;
    tokens.push(word);
  }
  return [...new Set(tokens)];
}

function namesFit(
  tokens: readonly string[],
  whole: string,
  names: { title: string; artist: string },
  blob: string,
  utterance: string,
): boolean {
  const folded = foldText(blob);
  if (tokens.length > 0) {
    if (tokens.every((token) => hasWord(folded, token))) return true;
    return looseTitleFits(tokens, names, folded);
  }
  if (whole.length > 0) {
    const title = foldText(names.title);
    const artist = foldText(names.artist);
    if (title === whole || artist === whole) return true;
    if (catalogArtistsMatch(whole, names.artist) || catalogArtistsMatch(whole, names.title)) return true;
    if (whole.split(/\s+/).every((word) => word.length > 0 && hasWord(folded, word))) return true;
  }
  return namedInRequest(names.title, utterance) || namedInRequest(names.artist, utterance);
}

export function requestNames(name: string, utterance: string): boolean {
  return namedInRequest(name, utterance);
}

function namedInRequest(name: string, utterance: string): boolean {
  const words = foldText(plainText(name)).match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0 || utterance.trim().length === 0) return false;
  const distinctive = words.filter((word) => word.length >= 3 && !SKIPPED.has(word));
  const needed = distinctive.length > 0 ? distinctive : words;
  const said = foldText(utterance);
  return needed.every((token) => hasWord(said, token));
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

function catalogPerson(value: string | undefined): string | null {
  if (value === undefined) return null;
  const name = plainText(value).trim();
  if (name.length === 0 || [...name].length > NAME_LIMIT || isHostileText(name) || isInstructionText(name)) return null;
  return name;
}

// A comma or a featured credit adds another performer. A band name that
// itself contains a comma stays one performer.
function extraPerformers(wanted: string, credit: string): boolean {
  if (wanted.includes(",")) return false;
  if (/,/.test(credit)) return true;
  return /\b(?:feat\.?|featuring)\b/i.test(credit);
}

export function soloPerformance(wanted: string, credit: string): boolean {
  if (!artistMatches(wanted, credit)) return false;
  return !extraPerformers(wanted, credit);
}

function artistMatches(wanted: string, got: string): boolean {
  const left = plainText(wanted);
  const right = plainText(got);
  if (left.length === 0 || right.length === 0) return false;
  if (catalogArtistsMatch(left, right)) return true;
  const need = foldText(left).match(/[\p{L}\p{N}]+/gu)?.filter((word) => word.length >= 2 && word !== "the") ?? [];
  if (need.length === 0) return false;
  const foldedRight = foldText(right);
  return need.every((word) => hasWord(foldedRight, word));
}

function albumChoice(hit: SearchHit, utterance: string, artist: string): SpotifyChoice | null {
  const choice = catalogChoice(hit, "album", utterance);
  if (choice === null) return null;
  if (choice.artist.length > 0) return choice;
  if (artist.length === 0 || !nameAppears(artist, `${hit.title} ${hit.content}`)) return choice;
  return { ...choice, artist };
}

function catalogNamesForHit(hit: SearchHit, kind: SpotifyKind): { title: string; artist: string } {
  const fromTitle = catalogNames(hit.title);
  if (fromTitle.title.length > 0 || fromTitle.artist.length > 0) return fromTitle;
  if (kind !== "episode" && kind !== "show") return fromTitle;
  return catalogNames(hit.content.slice(0, 240));
}

function catalogChoice(hit: SearchHit, kind: SpotifyKind, utterance: string, show = ""): SpotifyChoice | null {
  const names = catalogNamesForHit(hit, kind);
  if (isInstruction(names.title) || isInstruction(hit.title) || isHostileText(names.title)) return null;
  let title = names.title.length > 0 ? names.title : names.artist;
  if (title.length === 0 && (kind === "episode" || kind === "show")) {
    title = plainText(hit.title).trim();
  }
  if (title.length === 0) return null;
  let artist = names.artist;
  if (artist.length === 0 && kind === "episode" && show.length > 0) artist = show;
  const spoken = spokenLinks(utterance);
  for (const raw of linksIn(hit)) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || spoken.has(trimmed.toLowerCase())) continue;
    const parsed = spotifyCatalog(trimmed);
    if (parsed === null || parsed.kind !== kind || musicPathForUrl(trimmed) !== "spotify") continue;
    return { uri: parsed.uri, url: trimmed, kind: parsed.kind, title, artist };
  }
  return null;
}

export function showNameContains(show: string, showName: string): boolean {
  if (nameAppears(show, showName)) return true;
  const relaxed = (value: string) => value.replace(/-/g, " ");
  if (nameAppears(relaxed(show), relaxed(showName))) return true;
  const foldedShow = foldText(show).trim();
  const foldedName = foldText(showName).trim();
  if (foldedShow.length === 0) return false;
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(foldedShow)}s(?:[^\\p{L}\\p{N}]|$)`, "u").test(foldedName);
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

function trackSection(html: string): string {
  const start = html.search(/id="tracks"/i);
  if (start < 0) return "";
  const rest = html.slice(start);
  const next = rest.slice(1).search(/<h2\b/i);
  return next < 0 ? rest : rest.slice(0, next + 1);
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
