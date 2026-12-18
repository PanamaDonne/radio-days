import { foldText, isHostileText, isInstructionText, textContainsSecret } from "./music/plain-text.ts";
import { isCatalogRecord } from "./record.ts";
import { musicNetworkAllows } from "./network-rule.ts";
import { catalogTitlesMatch, safeCatalogName } from "./spotify-link.ts";
import { readLimitedBody, stationResolvesPublic, STREAM_TIMEOUT_MS, type StationLookup } from "./station.ts";

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export type StudioAlbum = {
  title: string;
  released: string;
};

export type CatalogAlbum = StudioAlbum & {
  studio: boolean;
};

const CATALOG_BYTES = 524_288;
const CATALOG_AGENT = "RadioDays/0.1 ( https://github.com/PanamaDonne/radio-days )";
const CATALOG_WAIT_MS = 1100;
const PAGE_SIZE = 100;
const MAX_CATALOG_PAGES = 100;

type CatalogRead = { ok: true; body: unknown } | { ok: false; reason: "miss" | "unavailable" };
type CatalogPace = { nextAt: number };
const ARTIST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_ARTIST_SCORE = 95;

export function musicBrainzArtistUrl(artist: string): string | null {
  const name = catalogName(artist);
  if (name === null) return null;
  const url = new URL("https://musicbrainz.org/ws/2/artist");
  url.searchParams.set("query", `artist:"${name}"`);
  url.searchParams.set("fmt", "json");
  url.searchParams.set("limit", "5");
  return url.toString();
}

export function readCatalogArtist(body: unknown, artist: string): { id: string; name: string } | null {
  if (!isCatalogRecord(body) || !Array.isArray(body.artists)) return null;
  let best: { id: string; name: string; score: number } | null = null;
  for (const row of body.artists) {
    if (!isCatalogRecord(row) || typeof row.name !== "string" || typeof row.id !== "string") continue;
    const id = catalogArtistId(row.id);
    if (id === null || typeof row.score !== "number" || row.score < MIN_ARTIST_SCORE) continue;
    if (!sameCatalogArtist(artist, row.name)) continue;
    if (best === null || row.score > best.score) best = { id, name: row.name, score: row.score };
  }
  if (best === null) return null;
  return { id: best.id, name: best.name };
}

function sameCatalogArtist(asked: string, named: string): boolean {
  const left = foldText(asked).trim();
  const right = foldText(named).trim();
  const leftAlnum = catalogArtistAlnum(left);
  const rightAlnum = catalogArtistAlnum(right);
  if (leftAlnum.length === 0 || rightAlnum.length === 0) return false;
  if (rightAlnum.length > leftAlnum.length && rightAlnum.startsWith(leftAlnum)) return false;
  if (dotBetweenLetterAndDigit(left) !== dotBetweenLetterAndDigit(right)) return false;
  if (twoLetterDot(left) !== twoLetterDot(right)) return false;
  return catalogArtistToken(left) === catalogArtistToken(right);
}

function catalogArtistAlnum(value: string): string {
  return value.replace(/[^a-z0-9]/g, "");
}

function dotBetweenLetterAndDigit(value: string): boolean {
  return /\.(?=\d)|(?<=\d)\./.test(value);
}

function twoLetterDot(value: string): boolean {
  return /^[a-z]\.[a-z]$/.test(value.replace(/\s/g, ""));
}

function isSingleLetterInitialism(value: string): boolean {
  const parts = value.split(/[./-]+/).filter((part) => part.length > 0);
  return parts.length >= 3 && parts.every((part) => part.length === 1 && /^[a-z]$/.test(part));
}

function initialismKey(value: string): string {
  return value
    .split(/[./-]+/)
    .filter((part) => part.length === 1 && /^[a-z]$/.test(part))
    .join("");
}

function slashHyphenKey(value: string): string {
  return value.replace(/[/\-\s]/g, "");
}

function catalogArtistToken(value: string): string {
  if (isSingleLetterInitialism(value)) return initialismKey(value);
  if (twoLetterDot(value)) return `two:${catalogArtistAlnum(value)}`;
  if (dotBetweenLetterAndDigit(value)) return `digit:${catalogArtistAlnum(value)}`;
  return slashHyphenKey(value);
}

export function readCatalogAlbums(body: unknown, secrets: readonly string[]): { albums: CatalogAlbum[]; total: number; page: number } | null {
  if (!isCatalogRecord(body) || !Array.isArray(body["release-groups"])) return null;
  const rows = body["release-groups"];
  const counted = body["release-group-count"];
  const total = typeof counted === "number" && counted >= rows.length ? counted : rows.length;
  const albums: CatalogAlbum[] = [];
  for (const row of rows) {
    const album = catalogAlbum(row, secrets);
    if (album !== null) albums.push(album);
  }
  return { albums, total, page: rows.length };
}

export function matchCatalogTitle(albums: readonly CatalogAlbum[], title: string): CatalogAlbum | null {
  let other: CatalogAlbum | null = null;
  for (const album of albums) {
    if (!catalogTitlesMatch(album.title, title)) continue;
    if (album.studio) return album;
    other ??= album;
  }
  return other;
}

export function pickStudioAlbum(albums: readonly StudioAlbum[], which: "first" | "latest"): StudioAlbum | null {
  const dated = albums.filter((album) => album.released.length > 0);
  if (dated.length === 0) return null;
  const ordered = [...dated].sort((left, right) => (left.released < right.released ? -1 : left.released > right.released ? 1 : 0));
  switch (which) {
    case "first":
      return ordered[0] ?? null;
    case "latest":
      return ordered[ordered.length - 1] ?? null;
    default: {
      const unreachable: never = which;
      return unreachable;
    }
  }
}

export async function lookupDiscography(
  artist: string,
  fetchImpl: FetchImpl,
  lookupHost: StationLookup | undefined,
  secrets: readonly string[],
): Promise<{ artist: string; albums: CatalogAlbum[] } | null | "unavailable"> {
  if (!musicNetworkAllows("musicbrainz")) return null;
  const name = catalogName(artist);
  if (name === null || textContainsSecret(name, secrets) || isHostileText(name) || isInstructionText(name)) return null;
  const artistUrl = musicBrainzArtistUrl(name);
  if (artistUrl === null) return null;
  const pace: CatalogPace = { nextAt: 0 };
  const artistBody = await readCatalog(artistUrl, fetchImpl, lookupHost, pace);
  if (!artistBody.ok) return "unavailable";
  const match = readCatalogArtist(artistBody.body, name);
  if (match === null) return "unavailable";
  const catalogArtist = safeCatalogName(match.name, secrets);
  if (catalogArtist.length === 0 || !sameCatalogArtist(name, catalogArtist)) return "unavailable";
  const albums: CatalogAlbum[] = [];
  let offset = 0;
  for (let pageIndex = 0; pageIndex < MAX_CATALOG_PAGES; pageIndex += 1) {
    const pageUrl = releaseUrl(match.id, offset);
    if (pageUrl === null) return "unavailable";
    const body = await readCatalog(pageUrl, fetchImpl, lookupHost, pace);
    if (!body.ok) return "unavailable";
    const page = readCatalogAlbums(body.body, secrets);
    if (page === null) return "unavailable";
    albums.push(...page.albums);
    if (page.page < PAGE_SIZE || offset + page.page >= page.total) return { artist: catalogArtist, albums };
    offset += PAGE_SIZE;
  }
  return "unavailable";
}

export function readAlbumForSong(body: unknown, song: string, artist: string, secrets: readonly string[]): { title: string; artist: string } | null {
  if (!isCatalogRecord(body) || !Array.isArray(body.recordings)) return null;
  const wantedArtist = foldText(artist);
  let cover: { title: string; artist: string } | null = null;
  for (const row of body.recordings) {
    const album = albumOnRecording(row, song, wantedArtist, secrets);
    if (album === null) continue;
    if (album.studio) return { title: album.title, artist: album.artist };
    cover ??= { title: album.title, artist: album.artist };
  }
  return cover;
}

export async function lookupAlbumForSong(
  song: string,
  artist: string,
  fetchImpl: FetchImpl,
  lookupHost: StationLookup | undefined,
  secrets: readonly string[],
): Promise<{ title: string; artist: string } | null> {
  if (!musicNetworkAllows("musicbrainz")) return null;
  const title = catalogName(song);
  const name = catalogName(artist);
  if (title === null || name === null || textContainsSecret(`${title} ${name}`, secrets) || isHostileText(title) || isHostileText(name)) return null;
  const url = new URL("https://musicbrainz.org/ws/2/recording");
  url.searchParams.set("query", `recording:"${title}" AND artist:"${name}"`);
  url.searchParams.set("fmt", "json");
  url.searchParams.set("limit", "5");
  const body = await readCatalog(url.toString(), fetchImpl, lookupHost, { nextAt: 0 });
  if (!body.ok) return null;
  return readAlbumForSong(body.body, title, name, secrets);
}

function catalogName(value: string): string | null {
  const name = value.trim().replaceAll('"', "");
  if (name.length === 0 || name.length > 120) return null;
  for (const char of name) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return null;
  }
  return name;
}

function catalogArtistId(value: string): string | null {
  if (!ARTIST_ID.test(value)) return null;
  return value.toLowerCase();
}

function releaseUrl(artistId: string, offset: number): string | null {
  const id = catalogArtistId(artistId);
  if (id === null || !Number.isInteger(offset) || offset < 0 || offset % PAGE_SIZE !== 0) return null;
  if (offset / PAGE_SIZE >= MAX_CATALOG_PAGES) return null;
  const url = new URL("https://musicbrainz.org/ws/2/release-group");
  url.searchParams.set("artist", id);
  url.searchParams.set("type", "album");
  url.searchParams.set("fmt", "json");
  url.searchParams.set("limit", String(PAGE_SIZE));
  url.searchParams.set("offset", String(offset));
  return url.toString();
}

function catalogRequest(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "musicbrainz.org") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (parsed.pathname !== "/ws/2/artist" && parsed.pathname !== "/ws/2/release-group" && parsed.pathname !== "/ws/2/recording") return false;
  return parsed.searchParams.get("fmt") === "json";
}

async function readCatalog(
  url: string,
  fetchImpl: FetchImpl,
  lookupHost: StationLookup | undefined,
  pace: CatalogPace,
): Promise<CatalogRead> {
  if (!catalogRequest(url)) return { ok: false, reason: "miss" };
  try {
    if (!(await stationResolvesPublic(url, lookupHost))) return { ok: false, reason: "unavailable" };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await paceCatalog(pace);
      const response = await fetchImpl(url, {
        method: "GET",
        redirect: "manual",
        headers: { accept: "application/json", "user-agent": CATALOG_AGENT },
        signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
      });
      if (response.status === 503 || response.status === 429) {
        await response.body?.cancel()?.catch(() => undefined);
        if (attempt === 0) continue;
        return { ok: false, reason: "unavailable" };
      }
      if (response.status !== 200) {
        await response.body?.cancel()?.catch(() => undefined);
        return { ok: false, reason: "unavailable" };
      }
      const type = response.headers.get("content-type") ?? "";
      if (!type.toLowerCase().includes("application/json")) {
        await response.body?.cancel()?.catch(() => undefined);
        return { ok: false, reason: "unavailable" };
      }
      const bytes = await readLimitedBody(response, CATALOG_BYTES);
      return { ok: true, body: JSON.parse(new TextDecoder().decode(bytes)) as unknown };
    } catch {
      return { ok: false, reason: "unavailable" };
    }
  }
  return { ok: false, reason: "unavailable" };
}

async function paceCatalog(pace: CatalogPace): Promise<void> {
  const now = Date.now();
  const delay = Math.max(0, pace.nextAt - now);
  pace.nextAt = now + delay + CATALOG_WAIT_MS;
  if (delay > 0) await waitForCatalog(delay);
}

function waitForCatalog(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

function catalogAlbum(row: unknown, secrets: readonly string[]): CatalogAlbum | null {
  if (!isCatalogRecord(row) || row["primary-type"] !== "Album" || !Array.isArray(row["secondary-types"])) return null;
  if (typeof row.title !== "string") return null;
  const title = safeCatalogName(row.title, secrets);
  if (title.length === 0 || isInstructionText(title)) return null;
  const dated = typeof row["first-release-date"] === "string" ? releasedOn(row["first-release-date"]) : null;
  const studio = row["secondary-types"].length === 0 && dated !== null;
  if (!studio && dated === null) return null;
  return { title, released: dated ?? "", studio };
}

function albumOnRecording(
  row: unknown,
  song: string,
  artist: string,
  secrets: readonly string[],
): { title: string; artist: string; studio: boolean } | null {
  if (!isCatalogRecord(row) || typeof row.title !== "string" || typeof row.score !== "number" || row.score < MIN_ARTIST_SCORE) return null;
  if (!catalogTitlesMatch(row.title, song)) return null;
  const credit = creditedArtist(row, artist, secrets);
  if (credit === null) return null;
  const releases = row.releases;
  if (!Array.isArray(releases)) return null;
  let other: { title: string; artist: string; studio: boolean } | null = null;
  for (const release of releases) {
    const album = releaseAlbum(release, secrets);
    if (album === null) continue;
    if (album.studio) return { title: album.title, artist: credit, studio: true };
    other ??= { title: album.title, artist: credit, studio: false };
  }
  return other;
}

function creditedArtist(row: Record<string, unknown>, artist: string, secrets: readonly string[]): string | null {
  const credit = row["artist-credit"];
  if (!Array.isArray(credit)) return null;
  for (const part of credit) {
    if (!isCatalogRecord(part) || typeof part.name !== "string") continue;
    const name = safeCatalogName(part.name, secrets);
    if (name.length > 0 && foldText(name) === artist) return name;
  }
  return null;
}

function releaseAlbum(release: unknown, secrets: readonly string[]): { title: string; studio: boolean } | null {
  if (!isCatalogRecord(release)) return null;
  const group = isCatalogRecord(release["release-group"]) ? release["release-group"] : null;
  const raw = group !== null && typeof group.title === "string" ? group.title : typeof release.title === "string" ? release.title : "";
  const title = safeCatalogName(raw, secrets);
  if (title.length === 0 || isInstructionText(title)) return null;
  const primary = group?.["primary-type"];
  if (primary !== "Album") return null;
  const secondary = group?.["secondary-types"];
  return { title, studio: Array.isArray(secondary) && secondary.length === 0 };
}

function releasedOn(value: string): string | null {
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(value);
  if (match?.[1] === undefined) return null;
  const year = Number(match[1]);
  const month = Number(match[2] ?? "1");
  const day = Number(match[3] ?? "1");
  if (year < 1000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${match[1]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

