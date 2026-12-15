import { EN } from "./messages.ts";
import { noteRequestedPlay, type MusicLog, type MusicSubject } from "./music/log.ts";
import { isHostileText, isInstructionText, textContainsSecret } from "./music/plain-text.ts";
import { pickTasteStation, unnamedRadioRequest } from "./music/station-choice.ts";
import type { TasteProfile } from "./music/taste.ts";
import { musicNetworkAllows } from "./network-rule.ts";
import { findPodcastEpisode, isEpisodeRequest } from "./podcast.ts";
import {
  artistChartUrl,
  bestAlbumRequest,
  bestEverPage,
  chartSiteSearch,
  chooseNamedTrack,
  chooseSpotifyLink,
  linkedArtistChart,
  namedChartLink,
  pickRankedAlbum,
  readRankedAlbums,
  readWinningSong,
  songLookupQuery,
  spotifyIdQuery,
  safeCatalogName,
  spokenAlbum,
  type AlbumRequest,
  type SpotifyChoice,
} from "./spotify-link.ts";
import { answerStation, readLimitedBody, stationResolvesPublic, stopStationPlayback, STATION_DEADLINE_MS, STREAM_TIMEOUT_MS, urlWasSpoken, type StationLookup } from "./station.ts";
import { localSpotifyApp, type SpotifyApp, type SpotifyPlay } from "./spotify-app.ts";
import { outboundAudioQuery, searchFailureText, type SearchHit, type SearchSession } from "./web-search.ts";
import { secretValues } from "./worker-env.ts";

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export type PlayReply = {
  text: string;
  calledModel: false;
  usedTokens: number;
  stationUrl?: string;
  startedUrl?: string;
};

export type PlaybackOutcome =
  | { ok: true; text: string; subject: MusicSubject; stationUrl?: string; startedUrl?: string }
  | { ok: false; text: string };

export type PlaybackContext = {
  utterance: string;
  protectedText: readonly string[];
  session: SearchSession;
  usedTokens: number;
  fetchImpl: FetchImpl;
  lookupHost?: StationLookup;
  musicLog?: MusicLog | null;
  taste?: TasteProfile | null;
  env: NodeJS.ProcessEnv;
  spotifyApp?: SpotifyApp;
};

export type PlaybackModule = {
  readonly id: string;
  accepts(utterance: string): boolean;
  play(context: PlaybackContext): Promise<PlaybackOutcome>;
};

export type PlaybackSetup = {
  modules?: readonly PlaybackModule[];
  spotifyApp?: SpotifyApp;
};

export type PlayRequest = {
  utterance: string;
  protectedText: readonly string[];
  session: SearchSession;
  usedTokens: number;
  fetchImpl: FetchImpl;
  lookupHost?: StationLookup;
  musicLog?: MusicLog | null;
  taste?: TasteProfile | null;
  env?: NodeJS.ProcessEnv;
  setup?: PlaybackSetup;
};

const SPOTIFY_WORD = /\bspotify\b/i;
const RADIO_REQUEST = /\b(?:p1|p2|p3|radio|station|podcast|stream)\b/i;
const CATALOG_REQUEST = /\b(?:albums?|artists?|songs?|tracks?)\b/i;

const spotifyModule: PlaybackModule = {
  id: "spotify",
  accepts(utterance) {
    return asksForSpotify(utterance);
  },
  play: playSpotify,
};

const podcastModule: PlaybackModule = {
  id: "podcast",
  accepts: isEpisodeRequest,
  play: playPodcast,
};

const webRadioModule: PlaybackModule = {
  id: "web-radio",
  accepts(utterance) {
    return !asksForSpotify(utterance);
  },
  play: playWebRadio,
};

export function playbackModules(extra: readonly PlaybackModule[] = []): readonly PlaybackModule[] {
  return [...extra, spotifyModule, podcastModule, webRadioModule];
}

export async function stopMusicPlayback(input: { env: NodeJS.ProcessEnv; spotifyApp?: SpotifyApp }): Promise<void> {
  stopStationPlayback();
  const app = input.spotifyApp ?? localSpotifyApp(input.env);
  await pauseSpotify(app);
}

export async function playRequest(input: PlayRequest): Promise<PlayReply> {
  const modules = input.setup?.modules ?? playbackModules();
  const chosen = modules.find((source) => source.accepts(input.utterance));
  if (chosen === undefined) return missed(input.usedTokens);
  const played = await chosen.play(contextFrom(input));
  if (!played.ok) return { text: played.text, calledModel: false, usedTokens: input.usedTokens };
  await rememberPlay(input.musicLog, played.subject);
  return {
    text: played.text,
    calledModel: false,
    usedTokens: input.usedTokens,
    stationUrl: played.stationUrl,
    startedUrl: played.startedUrl,
  };
}

function contextFrom(input: PlayRequest): PlaybackContext {
  return {
    utterance: input.utterance,
    protectedText: input.protectedText,
    session: input.session,
    usedTokens: input.usedTokens,
    fetchImpl: input.fetchImpl,
    lookupHost: input.lookupHost,
    musicLog: input.musicLog,
    taste: input.taste,
    env: input.env ?? process.env,
    spotifyApp: input.setup?.spotifyApp,
  };
}

function missed(usedTokens: number): PlayReply {
  return { text: EN.playbackFailed, calledModel: false, usedTokens };
}

function asksForSpotify(utterance: string): boolean {
  if (SPOTIFY_WORD.test(utterance)) return true;
  if (RADIO_REQUEST.test(utterance)) return false;
  return CATALOG_REQUEST.test(utterance);
}

async function playSpotify(context: PlaybackContext): Promise<PlaybackOutcome> {
  if (!musicNetworkAllows("spotify")) return { ok: false, text: EN.spotifyFailed };
  const app = context.spotifyApp ?? localSpotifyApp(context.env);
  if (!(await appIsRunning(app))) return { ok: false, text: EN.spotifyNotRunning };
  if (app.play === undefined) return { ok: false, text: EN.spotifyFailed };
  const secrets = [...secretValues(context.env), ...context.protectedText];
  if (textContainsSecret(context.utterance, secrets)) return { ok: false, text: EN.failed };
  const query = outboundAudioQuery(context.utterance, context.protectedText);
  if (!query.ok) return { ok: false, text: query.reason === "protected" ? EN.failed : EN.spotifyNotFound };
  const lookup = songLookupQuery(context.utterance, new Date());
  if (lookup !== null) {
    if (textContainsSecret(lookup, secrets) || isHostileText(lookup)) return { ok: false, text: EN.failed };
    const found = await context.session.search(lookup);
    if (!found.ok) return { ok: false, text: searchFailureText(found.reason) };
    const choice = await resolveSong(context, lookup, secrets, found.hits);
    if (choice === null) return { ok: false, text: found.hits.length === 0 ? EN.webSearchEmpty : EN.spotifyNotFound };
    return startSpotify(app, choice, secrets);
  }
  if (bestAlbumRequest(context.utterance) !== null) {
    const choice = await resolveSpotifyChoice(context, secrets);
    if (choice === null) return { ok: false, text: EN.spotifyNotFound };
    return startSpotify(app, choice, secrets);
  }
  const found = await context.session.search(spotifyIdQuery(catalogKind(context.utterance), catalogSearchName(query.query), ""));
  if (!found.ok) return { ok: false, text: searchFailureText(found.reason) };
  let choice = chooseSpotifyLink(found.hits, context.utterance);
  if (choice === null) choice = await resolveSpotifyChoice(context, secrets);
  if (choice === null) return { ok: false, text: found.hits.length === 0 ? EN.webSearchEmpty : EN.spotifyNotFound };
  return startSpotify(app, choice, secrets);
}

function catalogKind(utterance: string): "album" | "track" | "artist" | "any" {
  if (/\balbums?\b/i.test(utterance)) return "album";
  if (/\b(?:songs?|tracks?)\b/i.test(utterance)) return "track";
  if (/\bartists?\b/i.test(utterance)) return "artist";
  return "any";
}

function catalogSearchName(query: string): string {
  return query.replace(/\s+on spotify$/i, "").trim();
}

const CHART_BYTES = 131_072;
const MAX_CHART_PAGES = 2;
const MAX_ARTICLE_PAGES = 3;

async function resolveSpotifyChoice(context: PlaybackContext, secrets: readonly string[]): Promise<SpotifyChoice | null> {
  const album = bestAlbumRequest(context.utterance);
  if (album !== null) return resolveBestAlbum(context, album, secrets);
  return null;
}

async function resolveBestAlbum(
  context: PlaybackContext,
  album: AlbumRequest,
  secrets: readonly string[],
): Promise<SpotifyChoice | null> {
  // The site name leads so a search engine does not read the artist as a season or a film.
  const quoted = album.artist.includes('"') ? album.artist : `"${album.artist}"`;
  const lookup = `besteveralbums.com ${quoted} band`;
  if (textContainsSecret(lookup, secrets) || isHostileText(lookup)) return null;
  const found = await context.session.search(lookup);
  if (!found.ok) return null;
  const chart = await artistChartFor(context, found.hits, album.artist);
  if (chart === null) return null;
  const html = await readArtistChart(chart, context.fetchImpl, context.lookupHost);
  if (html === null) return null;
  const picked = pickRankedAlbum(readRankedAlbums(html), album.artist, album.decade, secrets);
  if (picked === null) return null;
  const asked = `Play ${picked.title} album by ${picked.artist}`;
  return searchCatalog(context, spotifyIdQuery("album", picked.title, picked.artist), asked, secrets);
}

async function artistChartFor(
  context: PlaybackContext,
  hits: readonly { title: string; content: string; url?: string }[],
  artist: string,
): Promise<string | null> {
  const direct = artistChartUrl(hits, context.utterance);
  if (direct !== null) return direct;
  let looked = 0;
  for (const hit of hits) {
    if (looked >= MAX_CHART_PAGES) break;
    const url = hit.url?.trim() ?? "";
    if (urlWasSpoken(context.utterance, url)) continue;
    if (!bestEverPage(url) || artistChartUrl([{ title: "", content: "", url }], context.utterance) !== null) continue;
    looked += 1;
    const html = await readArtistChart(url, context.fetchImpl, context.lookupHost);
    if (html === null) continue;
    const named = acceptedChart(context, namedChartLink(html, url, artist));
    if (named !== null) return named;
    const unlabeled = acceptedChart(context, linkedArtistChart(html, url));
    if (unlabeled !== null && !pageNamesAnotherArtist(html, artist)) return unlabeled;
    if (looked >= MAX_CHART_PAGES) break;
    const search = chartSiteSearch(html, url, artist);
    if (search === null || urlWasSpoken(context.utterance, search)) continue;
    looked += 1;
    const foundHtml = await readArtistChart(search, context.fetchImpl, context.lookupHost);
    if (foundHtml === null) continue;
    const linked = acceptedChart(context, namedChartLink(foundHtml, search, artist));
    if (linked !== null) return linked;
  }
  return null;
}

function acceptedChart(context: PlaybackContext, url: string | null): string | null {
  if (url === null || urlWasSpoken(context.utterance, url)) return null;
  if (artistChartUrl([{ title: "", content: "", url }], context.utterance) === null) return null;
  return url;
}

function pageNamesAnotherArtist(html: string, artist: string): boolean {
  const wanted = artist.trim().toLowerCase();
  if (wanted.length === 0) return false;
  const pattern = /<a\b[^>]*\bhref\s*=\s*["'][^"']*thechart\.php\?b=\d+[^"']*["'][^>]*>([^<]{1,120})<\/a>/gi;
  for (const match of html.matchAll(pattern)) {
    const label = (match[1] ?? "").replace(/&amp;/gi, "&").trim().toLowerCase();
    if (label.length > 0 && label !== wanted) return true;
  }
  return false;
}

async function searchCatalog(
  context: PlaybackContext,
  query: string,
  asked: string,
  secrets: readonly string[],
): Promise<SpotifyChoice | null> {
  if (textContainsSecret(query, secrets) || isHostileText(query) || isInstructionText(query)) return null;
  const found = await context.session.search(query);
  if (!found.ok) return null;
  return chooseSpotifyLink(found.hits, asked, context.utterance);
}

async function resolveSong(
  context: PlaybackContext,
  query: string,
  secrets: readonly string[],
  hits: readonly SearchHit[],
): Promise<SpotifyChoice | null> {
  if (textContainsSecret(query, secrets) || isHostileText(query)) return null;
  const direct = chooseNamedTrack(hits, context.utterance);
  if (direct !== null) return direct;
  const winner = await winningSong(context, hits, contestYear(query));
  if (winner === null) return null;
  const follow = spotifyIdQuery("track", winner.title, winner.artist);
  return searchCatalog(context, follow, `Play ${winner.title} song by ${winner.artist}`, secrets);
}

async function winningSong(
  context: PlaybackContext,
  hits: readonly { title: string; content: string; url?: string }[],
  year: number | undefined,
): Promise<{ title: string; artist: string } | null> {
  const fromHits = readWinningSong(hits.map((hit) => `${hit.title}. ${hit.content}`).join(" "), year);
  if (fromHits !== null) return fromHits;
  let looked = 0;
  for (const hit of hits) {
    const url = hit.url?.trim() ?? "";
    if (url.length === 0 || !url.startsWith("https://") || urlWasSpoken(context.utterance, url) || looked >= MAX_ARTICLE_PAGES) continue;
    looked += 1;
    const html = await readArtistChart(url, context.fetchImpl, context.lookupHost);
    if (html === null) continue;
    const winner = readWinningSong(html, year);
    if (winner !== null) return winner;
  }
  return null;
}

function contestYear(query: string): number | undefined {
  const match = /\b((?:19|20)\d{2})\b/.exec(query);
  if (match?.[1] === undefined) return undefined;
  return Number(match[1]);
}

async function readArtistChart(url: string, fetchImpl: FetchImpl, lookupHost?: StationLookup): Promise<string | null> {
  if (!(await stationResolvesPublic(url, lookupHost))) return null;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (response.status < 200 || response.status >= 300) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  const type = (response.headers.get("content-type") ?? "").toLowerCase();
  if (!type.includes("text/html") && !type.includes("application/xhtml+xml")) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  try {
    const bytes = await readLimitedBody(response, CHART_BYTES);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

async function appIsRunning(app: SpotifyApp): Promise<boolean> {
  try {
    return await app.running();
  } catch {
    return false;
  }
}

async function startSpotify(app: SpotifyApp, choice: SpotifyChoice, secrets: readonly string[]): Promise<PlaybackOutcome> {
  if (app.play === undefined) return { ok: false, text: EN.spotifyFailed };
  let played: SpotifyPlay | null;
  try {
    played = await app.play({ uri: choice.uri, title: choice.title, artist: choice.artist });
  } catch {
    return { ok: false, text: EN.spotifyFailed };
  }
  if (played === null) return { ok: false, text: EN.spotifyFailed };
  const named = spokenAlbum(catalogName(played.subject.title, choice.title, secrets), catalogName(played.subject.artist, choice.artist, secrets), secrets);
  if (named === null) {
    await pauseSpotify(app);
    return { ok: false, text: EN.spotifyFailed };
  }
  if (!(await radioHears(app))) {
    await pauseSpotify(app);
    return { ok: false, text: EN.spotifyNotHeard };
  }
  stopStationPlayback();
  return {
    ok: true,
    text: named.text,
    subject: { title: named.title, artist: named.artist },
    startedUrl: choice.url,
  };
}

function catalogName(primary: string, fallback: string, secrets: readonly string[]): string {
  const first = safeCatalogName(primary, secrets);
  if (first.length > 0) return first;
  return safeCatalogName(fallback, secrets);
}

async function radioHears(app: SpotifyApp): Promise<boolean> {
  if (app.reachesRadio === undefined) return false;
  try {
    return await app.reachesRadio();
  } catch {
    return false;
  }
}

async function pauseSpotify(app: SpotifyApp): Promise<void> {
  if (app.pause === undefined) return;
  try {
    if (!(await app.running())) return;
    await app.pause();
  } catch {
    return;
  }
}

async function playPodcast(context: PlaybackContext): Promise<PlaybackOutcome> {
  const secrets = [...secretValues(context.env), ...context.protectedText];
  const found = await findPodcastEpisode({
    utterance: context.utterance,
    protectedText: context.protectedText,
    session: context.session,
    fetchImpl: context.fetchImpl,
    lookupHost: context.lookupHost,
    secrets,
    signal: AbortSignal.timeout(STATION_DEADLINE_MS),
  });
  if (!found.ok) return { ok: false, text: found.text };
  const app = context.spotifyApp ?? localSpotifyApp(context.env);
  await pauseSpotify(app);
  return { ok: true, text: found.text, subject: found.subject, stationUrl: found.url };
}

async function playWebRadio(context: PlaybackContext): Promise<PlaybackOutcome> {
  if (!musicNetworkAllows("web-radio")) return { ok: false, text: EN.stationFailed };
  const secrets = [...secretValues(context.env), ...context.protectedText];
  if (textContainsSecret(context.utterance, secrets)) return { ok: false, text: EN.failed };
  const app = context.spotifyApp ?? localSpotifyApp(context.env);
  const signal = AbortSignal.timeout(STATION_DEADLINE_MS);
  if (context.taste !== undefined && context.taste !== null && unnamedRadioRequest(context.utterance) !== null) {
    const picked = await pickTasteStation({
      utterance: context.utterance,
      profile: context.taste,
      log: context.musicLog ?? null,
      session: context.session,
      fetchImpl: context.fetchImpl,
      lookupHost: context.lookupHost,
      protectedText: context.protectedText,
      env: context.env,
      signal,
    });
    if (picked.ok) {
      await pauseSpotify(app);
      return { ok: true, text: picked.text, subject: picked.subject, stationUrl: picked.stationUrl };
    }
    if (!picked.fallThrough) return { ok: false, text: picked.text };
  }
  const heard = await answerStation({
    utterance: context.utterance,
    protectedText: context.protectedText,
    session: context.session,
    usedTokens: context.usedTokens,
    fetchImpl: context.fetchImpl,
    lookupHost: context.lookupHost,
    secrets,
    signal,
  });
  if (heard.stationUrl === undefined || heard.subject === undefined) return { ok: false, text: heard.text };
  await pauseSpotify(app);
  return { ok: true, text: heard.text, subject: heard.subject, stationUrl: heard.stationUrl };
}

async function rememberPlay(log: MusicLog | null | undefined, subject: MusicSubject): Promise<void> {
  if (log === null || log === undefined) return;
  try {
    await noteRequestedPlay(log, subject);
  } catch {
    process.stderr.write(`${EN.memoryFailed}\n`);
  }
}
