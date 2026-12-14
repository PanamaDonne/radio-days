import { EN } from "./messages.ts";
import { noteRequestedPlay, type MusicLog, type MusicSubject } from "./music/log.ts";
import { isHostileText, textContainsSecret } from "./music/plain-text.ts";
import { pickTasteStation, unnamedRadioRequest } from "./music/station-choice.ts";
import type { TasteProfile } from "./music/taste.ts";
import { musicNetworkAllows } from "./network-rule.ts";
import {
  artistChartUrl,
  bestAlbumRequest,
  chooseCatalogHit,
  chooseSpotifyLink,
  pickRankedAlbum,
  readRankedAlbums,
  songLookupQuery,
  safeCatalogName,
  spokenAlbum,
  type AlbumRequest,
  type SpotifyChoice,
} from "./spotify-link.ts";
import { answerStation, readLimitedBody, stationResolvesPublic, stopStationPlayback, STATION_DEADLINE_MS, STREAM_TIMEOUT_MS, type StationLookup } from "./station.ts";
import { localSpotifyApp, type SpotifyApp, type SpotifyPlay } from "./spotify-app.ts";
import { outboundAudioQuery, searchFailureText, type SearchSession } from "./web-search.ts";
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

const webRadioModule: PlaybackModule = {
  id: "web-radio",
  accepts(utterance) {
    return !asksForSpotify(utterance);
  },
  play: playWebRadio,
};

export function playbackModules(extra: readonly PlaybackModule[] = []): readonly PlaybackModule[] {
  return [...extra, spotifyModule, webRadioModule];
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
  const found = await context.session.search(query.query);
  if (!found.ok) return { ok: false, text: searchFailureText(found.reason) };
  let choice = chooseSpotifyLink(found.hits, context.utterance);
  if (choice === null) choice = await resolveSpotifyChoice(context, secrets);
  if (choice === null) return { ok: false, text: found.hits.length === 0 ? EN.webSearchEmpty : EN.spotifyNotFound };
  return startSpotify(app, choice, secrets);
}

const CHART_BYTES = 131_072;

async function resolveSpotifyChoice(context: PlaybackContext, secrets: readonly string[]): Promise<SpotifyChoice | null> {
  const album = bestAlbumRequest(context.utterance);
  if (album !== null) return resolveBestAlbum(context, album, secrets);
  const songQuery = songLookupQuery(context.utterance, new Date());
  if (songQuery === null) return null;
  return resolveSong(context, songQuery, secrets);
}

async function resolveBestAlbum(
  context: PlaybackContext,
  album: AlbumRequest,
  secrets: readonly string[],
): Promise<SpotifyChoice | null> {
  const lookup = `${album.artist} best albums besteveralbums.com`;
  if (textContainsSecret(lookup, secrets) || isHostileText(lookup)) return null;
  const found = await context.session.search(lookup);
  if (!found.ok) return null;
  const chart = artistChartUrl(found.hits, context.utterance);
  if (chart === null) return null;
  const html = await readArtistChart(chart, context.fetchImpl, context.lookupHost);
  if (html === null) return null;
  const picked = pickRankedAlbum(readRankedAlbums(html), album.artist, album.decade, secrets);
  if (picked === null) return null;
  const query = `${picked.title} ${picked.artist} album`;
  if (textContainsSecret(query, secrets) || isHostileText(query)) return null;
  const again = await context.session.search(query);
  if (!again.ok) return null;
  return chooseSpotifyLink(again.hits, `Play ${picked.title} album by ${picked.artist}`, context.utterance);
}

async function resolveSong(context: PlaybackContext, query: string, secrets: readonly string[]): Promise<SpotifyChoice | null> {
  if (textContainsSecret(query, secrets) || isHostileText(query)) return null;
  const found = await context.session.search(query);
  if (!found.ok) return null;
  return chooseCatalogHit(found.hits, "track", context.utterance);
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
