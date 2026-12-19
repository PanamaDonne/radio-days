import { lookupAlbumForSong, lookupDiscography, matchCatalogTitle, pickStudioAlbum, type CatalogAlbum } from "./discography.ts";
import { askTitle, bareTitle, decadeBounds, type Heard } from "./heard.ts";
import { EN } from "./messages.ts";
import { noteRequestedPlay, type MusicLog, type MusicSubject } from "./music/log.ts";
import { catalogArtistsMatch } from "./music/catalog-artist.ts";
import { isHostileText, isInstructionText, textContainsSecret } from "./music/plain-text.ts";
import { playStoredStation } from "./music/stations.ts";
import type { TasteProfile } from "./music/taste.ts";
import { musicNetworkAllows } from "./network-rule.ts";
import {
  albumCitedBySong,
  artistChartUrl,
  bestEverPage,
  chartSiteSearch,
  datedAlbumTitles,
  chooseCatalogHit,
  episodeChoices,
  chooseFirstAlbum,
  chooseLatestAlbum,
  chooseNamedTrack,
  chooseShow,
  catalogTitlesMatch,
  chooseSpotifyLink,
  linkedArtistChart,
  namedChartLink,
  pickRankedAlbum,
  pickRankedTrack,
  readRankedAlbums,
  readRankedTracks,
  readWinningSong,
  requestNames,
  spotifyIdQuery,
  safeCatalogName,
  showNameContains,
  spokenAlbum,
  type AlbumRequest,
  type CatalogAsk,
  type SpotifyChoice,
} from "./spotify-link.ts";
import { answerStation, readLimitedBody, stationResolvesPublic, stopStationPlayback, STATION_DEADLINE_MS, STREAM_TIMEOUT_MS, urlWasSpoken, type StationLookup } from "./station.ts";
import { localSpotifyApp, type SpotifyApp, type SpotifyPlay } from "./spotify-app.ts";
import { searchFailureText, type SearchFailure, type SearchHit, type SearchSession } from "./web-search.ts";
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
  heard: Heard;
};

export type PlaybackModule = {
  readonly id: string;
  acceptsHeard(heard: Heard): boolean;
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
  heard: Heard;
};

const spotifyModule: PlaybackModule = {
  id: "spotify",
  acceptsHeard(heard) {
    return heard.action === "album" || heard.action === "track" || heard.action === "podcast";
  },
  play: playSpotify,
};

const webRadioModule: PlaybackModule = {
  id: "web-radio",
  acceptsHeard(heard) {
    return heard.action === "station" || heard.action === "search" || heard.action === "hold";
  },
  play: playWebRadio,
};

export function playbackModules(): readonly PlaybackModule[] {
  return [spotifyModule, webRadioModule];
}

export async function stopMusicPlayback(input: { env: NodeJS.ProcessEnv; spotifyApp?: SpotifyApp }): Promise<void> {
  stopStationPlayback();
  const app = input.spotifyApp ?? localSpotifyApp(input.env);
  await pauseSpotify(app);
}

export async function playRequest(input: PlayRequest): Promise<PlayReply> {
  const modules = input.setup?.modules ?? playbackModules();
  const chosen = modules.find((source) => source.acceptsHeard(input.heard));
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
    heard: input.heard,
  };
}

function missed(usedTokens: number): PlayReply {
  return { text: EN.playbackFailed, calledModel: false, usedTokens };
}

async function playSpotify(context: PlaybackContext): Promise<PlaybackOutcome> {
  if (!musicNetworkAllows("spotify")) return { ok: false, text: EN.spotifyFailed };
  const app = context.spotifyApp ?? localSpotifyApp(context.env);
  if (!(await appIsRunning(app))) return { ok: false, text: EN.spotifyNotRunning };
  if (app.play === undefined) return { ok: false, text: EN.spotifyFailed };
  const secrets = [...secretValues(context.env), ...context.protectedText];
  if (textContainsSecret(context.utterance, secrets)) return { ok: false, text: EN.failed };
  const heard = context.heard;
  if (heard.action === "podcast") {
    const show = podcastShow(heard);
    if (show.length === 0) return { ok: false, text: EN.spotifyNotFound };
    return playCatalogEpisode(context, app, show, secrets);
  }
  if (heard.action === "track" && (heard.contest.length > 0 || heard.year.length > 0)) {
    const lookup = contestQuery(heard, new Date());
    if (textContainsSecret(lookup, secrets) || isHostileText(lookup)) return { ok: false, text: EN.failed };
    const found = await context.session.search(lookup);
    if (!found.ok) return { ok: false, text: searchFailureText(found.reason) };
    const choice = await resolveSong(context, lookup, secrets, found.hits);
    if (choice === null) return { ok: false, text: found.hits.length === 0 ? EN.webSearchEmpty : EN.spotifyNotFound };
    return startSpotify(app, choice, secrets);
  }
  if (heard.action === "album" && heard.when === "best" && heard.artist.length > 0) {
    const album = { artist: heard.artist, decade: decadeBounds(heard.decade) };
    const choice = await resolveBestAlbum(context, album, secrets);
    if (choice === null) return { ok: false, text: EN.spotifyNotFound };
    return startSpotify(app, choice, secrets);
  }
  if (heard.action === "track" && heard.when === "best" && heard.artist.length > 0) {
    const choice = await resolveBestTrack(context, heard.artist, secrets);
    if (choice === null) return { ok: false, text: EN.spotifyNotFound };
    return startSpotify(app, choice, secrets);
  }
  if (heard.action === "album" && heard.when !== "best") {
    const catalog = await playAlbumFromCatalog(context, app, heard, secrets);
    if (catalog !== null) return catalog;
  }
  if (heard.action === "album" && heard.when === "first" && decadeBounds(heard.decade) === null) {
    const artist = heard.artist.trim().length > 0 ? heard.artist : askTitle(heard.title);
    if (artist.length > 0) {
      const queryText = spotifyIdQuery("album", "", artist);
      const blocked = blockedCatalogQuery(queryText, secrets);
      if (blocked !== null) return blocked;
      const found = await context.session.search(queryText);
      if (!found.ok) return { ok: false, text: searchFailureText(found.reason) };
      const choice = chooseFirstAlbum(
        found.hits,
        artist,
        context.utterance,
        heard.edition.trim().length === 0 ? new Set() : new Set([heard.edition.trim().toLowerCase()]),
      );
      if (choice === null) return { ok: false, text: found.hits.length === 0 ? EN.webSearchEmpty : EN.spotifyNotFound };
      return startSpotify(app, choice, secrets);
    }
  }
  if (heard.action === "album" && heard.when === "latest" && decadeBounds(heard.decade) === null) {
    const artist = heard.artist.trim().length > 0 ? heard.artist : bareTitle(heard.title);
    if (artist.length > 0) {
      const queryText = spotifyIdQuery("album", "", artist);
      const blocked = blockedCatalogQuery(queryText, secrets);
      if (blocked !== null) return blocked;
      const found = await context.session.search(queryText);
      if (!found.ok) return { ok: false, text: searchFailureText(found.reason) };
      const choice = chooseLatestAlbum(
        found.hits,
        artist,
        context.utterance,
        heard.edition.trim().length === 0 ? new Set() : new Set([heard.edition.trim().toLowerCase()]),
      );
      if (choice !== null) return startSpotify(app, choice, secrets);
      return { ok: false, text: found.hits.length === 0 ? EN.webSearchEmpty : EN.spotifyNotFound };
    }
  }
  if (heard.when === "song" && bareTitle(heard.title).length > 0) {
    const choice = await resolveAlbumForSong(context, { song: bareTitle(heard.title), artist: heard.artist }, secrets);
    if (choice === null) return { ok: false, text: EN.spotifyNotFound };
    return startSpotify(app, choice, secrets);
  }
  const ask = catalogAsk(heard);
  if (ask.title.length === 0 && ask.artist.length === 0 && ask.decade === null) {
    return playSpokenCatalog(context, app, ask.kind, secrets);
  }
  const catalogQuery = heard.query.length > 0 ? heard.query : spotifyIdQuery(ask.kind, ask.title, ask.artist);
  const blocked = blockedCatalogQuery(catalogQuery, secrets);
  if (blocked !== null) return blocked;
  const found = await context.session.search(catalogQuery);
  if (!found.ok) return { ok: false, text: searchFailureText(found.reason) };
  let choice = chooseSpotifyLink(found.hits, ask, context.utterance);
  if (choice === null && ask.kind === "track" && ask.title.length > 0 && ask.artist.length > 0) {
    const songQuery = spotifyIdQuery("track", ask.title, ask.artist).replace(/ track spotify$/, " song spotify");
    const blockedSong = blockedCatalogQuery(songQuery, secrets);
    if (blockedSong !== null) return blockedSong;
    choice = await searchCatalog(context, songQuery, ask, secrets);
  }
  if (choice === null && ask.kind === "track" && ask.title.length === 0 && ask.artist.length > 0) {
    for (const hit of found.hits) {
      const pick = chooseCatalogHit([hit], "track", context.utterance);
      if (pick !== null && catalogArtistsMatch(ask.artist, pick.artist)) {
        choice = pick;
        break;
      }
    }
  }
  if (choice === null && ask.kind === "track" && ask.title.length === 0 && ask.artist.length > 0) {
    const songQuery = spotifyIdQuery("track", "", ask.artist).replace(/ track spotify$/, " song spotify");
    const blockedSong = blockedCatalogQuery(songQuery, secrets);
    if (blockedSong !== null) return blockedSong;
    choice = await searchCatalog(context, songQuery, ask, secrets);
  }
  if (choice !== null) {
    const started = await startSpotify(app, choice, secrets);
    if (started.ok) return started;
    if (ask.kind === "track" && ask.title.length === 0 && ask.artist.length > 0) {
      const skip = choice.uri.toLowerCase();
      for (const hit of found.hits) {
        const alt = chooseCatalogHit([hit], "track", context.utterance);
        if (alt === null || alt.uri.toLowerCase() === skip || !catalogArtistsMatch(ask.artist, alt.artist)) continue;
        const retry = await startSpotify(app, alt, secrets);
        if (retry.ok) return retry;
      }
    }
    return started;
  }
  if (
    choice === null &&
    heard.action === "track" &&
    ask.title.length === 0 &&
    ask.artist.length === 0 &&
    (heard.contest.length > 0 || heard.year.length > 0)
  ) {
    const nowYear = new Date().getFullYear();
    const fromHeard =
      heard.year === "this" || heard.year.length === 0
        ? nowYear
        : heard.year.length === 4
          ? Number(heard.year)
          : undefined;
    const scoredYear = fromHeard ?? contestYear(catalogQuery) ?? nowYear;
    const winner = await winningSong(context, found.hits, scoredYear);
    if (winner !== null) {
      const follow = await searchCatalog(
        context,
        spotifyIdQuery("track", winner.title, winner.artist),
        namedAsk("track", winner.title, winner.artist),
        secrets,
      );
      if (follow !== null) return startSpotify(app, follow, secrets);
    }
  }
  if (ask.decade !== null && ask.artist.length > 0) {
    const dated = datedAlbumTitles(found.hits.map((hit) => `${hit.title} ${hit.content}`).join("\n"), ask.decade);
    for (const title of dated.slice(0, 2)) {
      const next = await searchCatalog(context, spotifyIdQuery("album", title, ask.artist), namedAsk("album", title, ask.artist), secrets);
      if (next !== null) return startSpotify(app, next, secrets);
    }
  }
  if (ask.kind !== "track" && ask.title.length > 0) {
    const titleQuery = spotifyIdQuery(ask.kind, ask.title, "");
    const blockedTitle = blockedCatalogQuery(titleQuery, secrets);
    if (blockedTitle !== null) return blockedTitle;
    const titled = await context.session.search(titleQuery);
    if (!titled.ok) return { ok: false, text: searchFailureText(titled.reason) };
    const titledAsk = requestNames(ask.artist, context.utterance) ? ask : { ...ask, artist: "" };
    const titleChoice = chooseSpotifyLink(titled.hits, titledAsk, context.utterance);
    if (titleChoice !== null) return startSpotify(app, titleChoice, secrets);
  }
  return { ok: false, text: found.hits.length === 0 ? EN.webSearchEmpty : EN.spotifyNotFound };
}

function podcastShow(heard: Heard): string {
  const show = bareTitle(heard.show);
  const title = bareTitle(heard.title);
  if (title.length === 0) return show;
  if (show.length === 0) return title;
  if (title.length > show.length && title.toLowerCase().includes(show.toLowerCase())) return title;
  return show;
}

function namedAsk(kind: CatalogAsk["kind"], title: string, artist: string): CatalogAsk {
  return { kind, title, artist, decade: null, edition: new Set() };
}

function spokenCatalogQuery(query: string): string {
  const text = query.trim();
  if (text.length === 0) return "";
  if (/\bspotify\b/i.test(text)) return text;
  return `${text} spotify`;
}

async function playSpokenCatalog(
  context: PlaybackContext,
  app: SpotifyApp,
  kind: CatalogAsk["kind"],
  secrets: readonly string[],
): Promise<PlaybackOutcome> {
  const queryText = spokenCatalogQuery(context.heard.query);
  if (queryText.length === 0) return { ok: false, text: EN.spotifyNotFound };
  const blocked = blockedCatalogQuery(queryText, secrets);
  if (blocked !== null) return blocked;
  const found = await context.session.search(queryText);
  if (!found.ok) return { ok: false, text: searchFailureText(found.reason) };
  const choice = spokenChoice(found.hits, kind, context.utterance);
  if (choice === null) return { ok: false, text: found.hits.length === 0 ? EN.webSearchEmpty : EN.spotifyNotFound };
  return startSpotify(app, choice, secrets);
}

function spokenChoice(hits: readonly SearchHit[], kind: CatalogAsk["kind"], utterance: string): SpotifyChoice | null {
  const choice = chooseSpotifyLink(hits, namedAsk(kind, "", ""), utterance);
  if (choice !== null || kind !== "episode") return choice;
  return chooseSpotifyLink(hits, namedAsk("show", "", ""), utterance);
}

function catalogAsk(heard: Heard): CatalogAsk {
  const artist = heard.artist.trim();
  const title = (heard.when === "latest" || heard.when === "any" || heard.when === "first") && artist.length > 0 ? "" : askTitle(heard.title);
  const kind = askKind(heard, title);
  return {
    kind,
    title,
    artist,
    decade: decadeBounds(heard.decade),
    edition: heard.edition.trim().length === 0 ? new Set() : new Set([heard.edition.trim().toLowerCase()]),
  };
}

function askKind(heard: Heard, title: string): CatalogAsk["kind"] {
  if (heard.action === "track") return "track";
  if (heard.action === "album") return "album";
  if (heard.query.includes(" album ")) return "album";
  if (heard.query.includes(" track ")) return "track";
  if (title.length === 0 && heard.artist.length === 0) return "any";
  return "any";
}

function contestQuery(heard: Heard, now: Date): string {
  const year = heard.year === "this" || heard.year.length === 0 ? String(now.getFullYear()) : heard.year;
  if (heard.contest.length > 0) return `${heard.contest} ${year} winner`.replace(/\s+/g, " ").trim();
  if (heard.query.length > 0) return heard.query;
  return `${heard.contest} ${year} winner`.replace(/\s+/g, " ").trim();
}

const CHART_BYTES = 524_288;
const MAX_CHART_PAGES = 2;
const MAX_ARTICLE_PAGES = 3;

async function resolveBestAlbum(
  context: PlaybackContext,
  album: AlbumRequest,
  secrets: readonly string[],
): Promise<SpotifyChoice | null> {
  const html = await loadArtistChart(context, album.artist, secrets);
  if (html === null) return null;
  const picked = pickRankedAlbum(readRankedAlbums(html), album.artist, album.decade, secrets);
  if (picked === null) return null;
  return searchCatalog(context, spotifyIdQuery("album", picked.title, picked.artist), namedAsk("album", picked.title, picked.artist), secrets);
}

async function resolveBestTrack(
  context: PlaybackContext,
  artist: string,
  secrets: readonly string[],
): Promise<SpotifyChoice | null> {
  const html = await loadArtistChart(context, artist, secrets);
  if (html === null) return null;
  const picked = pickRankedTrack(readRankedTracks(html), artist, secrets);
  if (picked === null) return null;
  return searchCatalog(context, spotifyIdQuery("track", picked.title, picked.artist), namedAsk("track", picked.title, picked.artist), secrets);
}

async function loadArtistChart(context: PlaybackContext, artist: string, secrets: readonly string[]): Promise<string | null> {
  // The site name leads so a search engine does not read the artist as a season or a film.
  const quoted = artist.includes('"') ? artist : `"${artist}"`;
  const lookup = `besteveralbums.com ${quoted} band`;
  if (textContainsSecret(lookup, secrets) || isHostileText(lookup)) return null;
  const found = await context.session.search(lookup);
  if (!found.ok) return null;
  for (const url of rankedChartUrls(found.hits, context.utterance)) {
    const html = await readArtistChart(url, context.fetchImpl, context.lookupHost);
    if (html !== null) return html;
  }
  const chart = await artistChartFor(context, found.hits, artist);
  if (chart === null) return null;
  return readArtistChart(chart, context.fetchImpl, context.lookupHost);
}

function rankedChartUrls(hits: readonly { url?: string }[], utterance: string): string[] {
  const found: string[] = [];
  for (const hit of hits) {
    const url = hit.url?.trim() ?? "";
    if (url.length === 0 || found.includes(url)) continue;
    if (artistChartUrl([{ title: "", content: "", url }], utterance) === null) continue;
    found.push(url);
  }
  found.sort((left, right) => chartHostRank(left) - chartHostRank(right));
  return found;
}

function chartHostRank(url: string): number {
  try {
    return new URL(url).hostname.toLowerCase() === "www.besteveralbums.com" ? 0 : 1;
  } catch {
    return 1;
  }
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

function blockedCatalogQuery(query: string, secrets: readonly string[]): PlaybackOutcome | null {
  if (textContainsSecret(query, secrets) || isHostileText(query) || isInstructionText(query)) return { ok: false, text: EN.failed };
  return null;
}

async function playCatalogEpisode(
  context: PlaybackContext,
  app: SpotifyApp,
  show: string,
  secrets: readonly string[],
): Promise<PlaybackOutcome> {
  const queries = [
    spotifyIdQuery("episode", show, ""),
    `"${show}" latest episode spotify`,
    spotifyIdQuery("show", show, ""),
    `${show.replace(/"/g, "")} podcast spotify`,
  ];
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  let searchFailed: SearchFailure | null = null;
  for (const query of queries) {
    const blocked = blockedCatalogQuery(query, secrets);
    if (blocked !== null) return blocked;
    const found = await context.session.search(query);
    if (!found.ok) {
      searchFailed = found.reason;
      continue;
    }
    for (const hit of found.hits) {
      const key = `${hit.url ?? ""}\t${hit.title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push(hit);
    }
  }
  if (hits.length === 0) {
    if (searchFailed !== null) return { ok: false, text: searchFailureText(searchFailed) };
    return { ok: false, text: EN.webSearchEmpty };
  }
  const pref = { latest: context.heard.when === "latest", trailer: context.heard.edition === "trailer" };
  let last: PlaybackOutcome = { ok: false, text: EN.spotifyNotFound };
  for (const episode of episodeChoices(hits, show, context.utterance, pref)) {
    const started = await startNamedShow(app, episode, show, secrets);
    if (started.ok) return started;
    last = started;
  }
  const choice = chooseShow(hits, show, context.utterance);
  if (choice !== null) {
    const started = await startNamedShow(app, choice, show, secrets);
    if (started.ok) return started;
    last = started;
  }
  return last;
}

async function startNamedShow(
  app: SpotifyApp,
  choice: SpotifyChoice,
  show: string,
  secrets: readonly string[],
): Promise<PlaybackOutcome> {
  const started = await startSpotify(app, choice, secrets);
  if (!started.ok) return started;
  if (choice.kind === "episode" && showNameContains(show, choice.artist)) return started;
  const reported = choice.kind === "episode" ? started.subject.artist : started.subject.title;
  if (showNameContains(show, reported)) return started;
  await pauseSpotify(app);
  return { ok: false, text: EN.spotifyNotFound };
}

async function resolveAlbumForSong(
  context: PlaybackContext,
  request: { song: string; artist: string },
  secrets: readonly string[],
): Promise<SpotifyChoice | null> {
  const query = spotifyIdQuery("track", request.song, request.artist);
  if (blockedCatalogQuery(query, secrets) !== null) return null;
  const found = await context.session.search(query);
  if (!found.ok) return null;
  const cited = albumCitedBySong(found.hits);
  if (cited === null) return null;
  const artist = cited.artist.length > 0 ? cited.artist : request.artist;
  return searchCatalog(context, spotifyIdQuery("album", cited.title, artist), namedAsk("album", cited.title, artist), secrets);
}

async function playAlbumFromCatalog(
  context: PlaybackContext,
  app: SpotifyApp,
  heard: Heard,
  secrets: readonly string[],
): Promise<PlaybackOutcome | null> {
  if (heard.when === "song") {
    const song = bareTitle(heard.title);
    if (song.length === 0 || heard.artist.trim().length === 0) return null;
    const named = await lookupAlbumForSong(song, heard.artist, context.fetchImpl, context.lookupHost, secrets);
    if (named === null) return null;
    return playNamedAlbum(context, app, named.title, named.artist, secrets);
  }
  const artist = albumArtist(heard);
  if (artist.length === 0) return null;
  const discography = await lookupDiscography(artist, context.fetchImpl, context.lookupHost, secrets);
  if (discography === "unavailable") return null;
  if (discography === null) return null;
  const decade = decadeBounds(heard.decade);
  const studio = discography.albums.filter((album) => album.studio);
  if (heard.when === "first" || heard.when === "latest") {
    const pool = decade === null ? studio : studio.filter((album) => inDecade(album, decade));
    const picked = pickStudioAlbum(pool, heard.when);
    if (picked === null) return null;
    const editions = heard.edition.trim().length === 0 ? new Set<string>() : new Set([heard.edition.trim().toLowerCase()]);
    const queryText = spotifyIdQuery("album", "", discography.artist);
    const blocked = blockedCatalogQuery(queryText, secrets);
    let artistAlbumHits: readonly SearchHit[] = [];
    if (blocked === null) {
      const found = await context.session.search(queryText);
      if (found.ok) {
        artistAlbumHits = found.hits;
        const byTitle = chooseSpotifyLink(
          found.hits,
          namedAsk("album", picked.title, discography.artist),
          context.utterance,
        );
        if (byTitle !== null) {
          const started = await startSpotify(app, byTitle, secrets);
          if (started.ok) return started;
        }
      }
    }
    const named = await playNamedAlbum(context, app, picked.title, discography.artist, secrets);
    if (named.ok) return named;
    if (decade === null && artistAlbumHits.length > 0) {
      const catalogAsk = namedAsk("album", picked.title, discography.artist);
      const byCatalog =
        heard.when === "first" || heard.when === "latest"
          ? chooseSpotifyLink(artistAlbumHits, catalogAsk, context.utterance)
          : null;
      const ranked =
        byCatalog ??
        (heard.when === "first"
          ? chooseFirstAlbum(artistAlbumHits, discography.artist, context.utterance, editions)
          : chooseLatestAlbum(artistAlbumHits, discography.artist, context.utterance, editions));
      if (ranked !== null) {
        const started = await startSpotify(app, ranked, secrets);
        if (started.ok) return started;
      }
    }
    return null;
  }
  const title = heard.when === "any" ? "" : askTitle(heard.title);
  if (title.length > 0) {
    const matched = matchCatalogTitle(discography.albums, title);
    if (matched !== null && (decade === null || inDecade(matched, decade))) {
      return playNamedAlbum(context, app, matched.title, discography.artist, secrets);
    }
    if (decade === null) return null;
  }
  const pool = decade === null ? studio : studio.filter((album) => inDecade(album, decade));
  if (pool.length === 0) return decade === null ? null : { ok: false, text: EN.spotifyNotFound };
  return playStudioChoice(context, app, discography.artist, pool, secrets);
}

async function playStudioChoice(
  context: PlaybackContext,
  app: SpotifyApp,
  artist: string,
  albums: readonly CatalogAlbum[],
  secrets: readonly string[],
): Promise<PlaybackOutcome> {
  const queryText = spotifyIdQuery("album", "", artist);
  const blocked = blockedCatalogQuery(queryText, secrets);
  if (blocked !== null) return blocked;
  const found = await context.session.search(queryText);
  if (!found.ok) return { ok: false, text: searchFailureText(found.reason) };
  for (const hit of found.hits) {
    const choice = chooseSpotifyLink([hit], namedAsk("album", "", artist), context.utterance);
    if (choice === null || !albums.some((album) => catalogTitlesMatch(choice.title, album.title))) continue;
    return startSpotify(app, choice, secrets);
  }
  const named = pickStudioAlbum(albums, "latest");
  if (named === null) return { ok: false, text: found.hits.length === 0 ? EN.webSearchEmpty : EN.spotifyNotFound };
  return playNamedAlbum(context, app, named.title, artist, secrets);
}

async function playNamedAlbum(
  context: PlaybackContext,
  app: SpotifyApp,
  title: string,
  artist: string,
  secrets: readonly string[],
): Promise<PlaybackOutcome> {
  const queryText = spotifyIdQuery("album", title, artist);
  const blocked = blockedCatalogQuery(queryText, secrets);
  if (blocked !== null) return blocked;
  const found = await context.session.search(queryText);
  if (!found.ok) return { ok: false, text: searchFailureText(found.reason) };
  const choice = chooseSpotifyLink(found.hits, namedAsk("album", title, artist), context.utterance);
  if (choice === null) return { ok: false, text: found.hits.length === 0 ? EN.webSearchEmpty : EN.spotifyNotFound };
  return startSpotify(app, choice, secrets);
}

function albumArtist(heard: Heard): string {
  if (heard.artist.trim().length > 0) return heard.artist;
  if (heard.when === "latest") return bareTitle(heard.title);
  if (heard.when === "first" || heard.when === "any") return askTitle(heard.title);
  return "";
}

function inDecade(album: { released: string }, decade: { start: number; end: number }): boolean {
  const year = Number(album.released.slice(0, 4));
  return year >= decade.start && year <= decade.end;
}

async function searchCatalog(
  context: PlaybackContext,
  query: string,
  ask: CatalogAsk,
  secrets: readonly string[],
): Promise<SpotifyChoice | null> {
  if (textContainsSecret(query, secrets) || isHostileText(query) || isInstructionText(query)) return null;
  const found = await context.session.search(query);
  if (!found.ok) return null;
  return chooseSpotifyLink(found.hits, ask, context.utterance);
}

async function resolveSong(
  context: PlaybackContext,
  query: string,
  secrets: readonly string[],
  hits: readonly SearchHit[],
): Promise<SpotifyChoice | null> {
  if (textContainsSecret(query, secrets) || isHostileText(query)) return null;
  const winner = await winningSong(context, hits, contestYear(query));
  if (winner !== null) {
    const follow = spotifyIdQuery("track", winner.title, winner.artist);
    const picked = await searchCatalog(context, follow, namedAsk("track", winner.title, winner.artist), secrets);
    if (picked !== null) return picked;
  }
  return chooseNamedTrack(hits, context.utterance);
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

async function playWebRadio(context: PlaybackContext): Promise<PlaybackOutcome> {
  try {
    if (!musicNetworkAllows("web-radio")) return { ok: false, text: EN.stationFailed };
    const secrets = [...secretValues(context.env), ...context.protectedText];
    if (textContainsSecret(context.utterance, secrets)) return { ok: false, text: EN.failed };
    const app = context.spotifyApp ?? localSpotifyApp(context.env);
    const signal = AbortSignal.timeout(STATION_DEADLINE_MS);
    const taste = tasteRequest(context.heard);
    if (context.taste !== undefined && context.taste !== null && taste !== null) {
      const picked = await playStoredStation({
        profile: context.taste,
        session: context.session,
        log: context.musicLog ?? null,
        secrets,
        fetchImpl: context.fetchImpl,
        lookupHost: context.lookupHost,
        hint: taste.hint,
        signal,
      });
      if (picked.ok) {
        await pauseSpotify(app);
        return { ok: true, text: picked.text, subject: picked.subject, stationUrl: picked.stationUrl };
      }
      if (!picked.fallThrough) return { ok: false, text: picked.text };
    }
    const station = await answerStation({
      utterance: context.utterance,
      protectedText: context.protectedText,
      session: context.session,
      usedTokens: context.usedTokens,
      fetchImpl: context.fetchImpl,
      lookupHost: context.lookupHost,
      secrets,
      signal,
      query: stationPlayQuery(context.heard, context.utterance),
      obey: context.heard.action === "hold",
    });
    if (station.stationUrl === undefined || station.subject === undefined) return { ok: false, text: station.text };
    await pauseSpotify(app);
    return { ok: true, text: station.text, subject: station.subject, stationUrl: station.stationUrl };
  } catch {
    return { ok: false, text: EN.stationFailed };
  }
}

function stationPlayQuery(heard: Heard, utterance: string): string {
  const code = swedishRadioCode(heard.name) ?? swedishRadioCode(heard.query) ?? swedishRadioCode(utterance);
  if (code !== null) return `${code} radio`;
  const query = heard.query.trim();
  return query.length > 0 ? query : utterance.trim();
}

function swedishRadioCode(text: string): string | null {
  const match = /\bp([1-4])\b/i.exec(text.trim());
  if (match?.[1] === undefined) return null;
  return `P${match[1]}`;
}

function tasteRequest(heard: Heard): { hint: string | null } | null {
  if (heard.action !== "station") return null;
  if (heard.when === "any") return { hint: null };
  if (heard.name.length > 0 && heard.name !== heard.query) return { hint: heard.name };
  return null;
}

async function rememberPlay(log: MusicLog | null | undefined, subject: MusicSubject): Promise<void> {
  if (log === null || log === undefined) return;
  try {
    await noteRequestedPlay(log, subject);
  } catch {
    process.stderr.write(`${EN.memoryFailed}\n`);
  }
}
