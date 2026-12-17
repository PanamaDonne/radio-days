import { foldText, isHostileText, isInstructionText, textContainsSecret } from "./music/plain-text.ts";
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
const CATALOG_AGENT = "RadioDays/0.1 (local home radio)";
const CATALOG_WAIT_MS = 1100;

type CatalogRead = { ok: true; body: unknown } | { ok: false; reason: "miss" | "unavailable" };
const ARTIST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_OFFSETS = [0, 100, 200] as const;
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
  if (!isRecord(body) || !Array.isArray(body.artists)) return null;
  const wanted = foldText(artist);
  let best: { id: string; name: string; score: number } | null = null;
  for (const row of body.artists) {
    if (!isRecord(row) || typeof row.name !== "string" || typeof row.id !== "string") continue;
    if (!ARTIST_ID.test(row.id) || typeof row.score !== "number" || row.score < MIN_ARTIST_SCORE) continue;
    if (foldText(row.name) !== wanted) continue;
    if (best === null || row.score > best.score) best = { id: row.id, name: row.name, score: row.score };
  }
  if (best === null) return null;
  return { id: best.id, name: best.name };
}

export function readStudioAlbums(body: unknown, secrets: readonly string[]): { albums: StudioAlbum[]; total: number; page: number } | null {
  const page = readCatalogAlbums(body, secrets);
  if (page === null) return null;
  return {
    albums: page.albums.filter((album) => album.studio).map((album) => ({ title: album.title, released: album.released })),
    total: page.total,
    page: page.page,
  };
}

export function readCatalogAlbums(body: unknown, secrets: readonly string[]): { albums: CatalogAlbum[]; total: number; page: number } | null {
  if (!isRecord(body) || !Array.isArray(body["release-groups"])) return null;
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
  const artistBody = await readCatalog(artistUrl, fetchImpl, lookupHost);
  if (!artistBody.ok) return artistBody.reason === "unavailable" ? "unavailable" : null;
  const match = readCatalogArtist(artistBody.body, name);
  if (match === null) return null;
  const catalogArtist = safeCatalogName(match.name, secrets);
  if (catalogArtist.length === 0 || foldText(catalogArtist) !== foldText(name)) return null;
  const albums: CatalogAlbum[] = [];
  for (const offset of PAGE_OFFSETS) {
    const pageUrl = releaseUrl(match.id, offset);
    if (pageUrl === null) return null;
    const body = await readCatalog(pageUrl, fetchImpl, lookupHost);
    if (!body.ok) return body.reason === "unavailable" ? "unavailable" : null;
    const page = readCatalogAlbums(body.body, secrets);
    if (page === null) return null;
    albums.push(...page.albums);
    if (offset + page.page >= page.total || page.page < 100) break;
  }
  return { artist: catalogArtist, albums };
}

export async function lookupStudioAlbum(
  artist: string,
  which: "first" | "latest",
  fetchImpl: FetchImpl,
  lookupHost: StationLookup | undefined,
  secrets: readonly string[],
): Promise<{ title: string; artist: string } | null> {
  const discography = await lookupDiscography(artist, fetchImpl, lookupHost, secrets);
  if (discography === null || discography === "unavailable") return null;
  const picked = pickStudioAlbum(
    discography.albums.filter((album) => album.studio),
    which,
  );
  if (picked === null) return null;
  return { title: picked.title, artist: discography.artist };
}

export function readAlbumForSong(body: unknown, song: string, artist: string, secrets: readonly string[]): { title: string; artist: string } | null {
  if (!isRecord(body) || !Array.isArray(body.recordings)) return null;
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
  const body = await readCatalog(url.toString(), fetchImpl, lookupHost);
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

function releaseUrl(artistId: string, offset: number): string | null {
  if (!ARTIST_ID.test(artistId) || !PAGE_OFFSETS.includes(offset as (typeof PAGE_OFFSETS)[number])) return null;
  const url = new URL("https://musicbrainz.org/ws/2/release-group");
  url.searchParams.set("artist", artistId.toLowerCase());
  url.searchParams.set("type", "album");
  url.searchParams.set("fmt", "json");
  url.searchParams.set("limit", "100");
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

async function readCatalog(url: string, fetchImpl: FetchImpl, lookupHost: StationLookup | undefined): Promise<CatalogRead> {
  if (!catalogRequest(url)) return { ok: false, reason: "miss" };
  try {
    if (!(await stationResolvesPublic(url, lookupHost))) return { ok: false, reason: "miss" };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        redirect: "manual",
        headers: { accept: "application/json", "user-agent": CATALOG_AGENT },
        signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
      });
      if (response.status === 503 || response.status === 429) {
        await response.body?.cancel()?.catch(() => undefined);
        if (attempt === 0) {
          await waitForCatalog();
          continue;
        }
        return { ok: false, reason: "unavailable" };
      }
      if (response.status !== 200) {
        await response.body?.cancel()?.catch(() => undefined);
        return { ok: false, reason: "unavailable" };
      }
      const type = response.headers.get("content-type") ?? "";
      if (!type.toLowerCase().includes("application/json")) return { ok: false, reason: "miss" };
      const bytes = await readLimitedBody(response, CATALOG_BYTES);
      return { ok: true, body: JSON.parse(new TextDecoder().decode(bytes)) as unknown };
    } catch {
      return { ok: false, reason: "unavailable" };
    }
  }
  return { ok: false, reason: "unavailable" };
}

function waitForCatalog(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, CATALOG_WAIT_MS);
  });
}

function catalogAlbum(row: unknown, secrets: readonly string[]): CatalogAlbum | null {
  if (!isRecord(row) || row["primary-type"] !== "Album" || !Array.isArray(row["secondary-types"])) return null;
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
  if (!isRecord(row) || typeof row.title !== "string" || typeof row.score !== "number" || row.score < MIN_ARTIST_SCORE) return null;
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
    if (!isRecord(part) || typeof part.name !== "string") continue;
    const name = safeCatalogName(part.name, secrets);
    if (name.length > 0 && foldText(name) === artist) return name;
  }
  return null;
}

function releaseAlbum(release: unknown, secrets: readonly string[]): { title: string; studio: boolean } | null {
  if (!isRecord(release)) return null;
  const group = isRecord(release["release-group"]) ? release["release-group"] : null;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
