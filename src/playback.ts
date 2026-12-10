import { EN } from "./messages.ts";
import { noteRequestedPlay, type MusicLog, type MusicSubject } from "./music/log.ts";
import { textContainsSecret } from "./music/plain-text.ts";
import { pickTasteStation, unnamedRadioRequest } from "./music/station-choice.ts";
import type { TasteProfile } from "./music/taste.ts";
import { answerStation, type StationLookup } from "./station.ts";
import { localSpotifyApp, type SpotifyApp, type SpotifyPlay } from "./spotify-app.ts";
import type { SearchSession } from "./web-search.ts";
import { secretValues } from "./worker-env.ts";

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export type PlayReply = {
  text: string;
  calledModel: false;
  usedTokens: number;
  stationUrl?: string;
};

export type PlaybackOutcome =
  | { ok: true; text: string; subject: MusicSubject; stationUrl?: string }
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
  return SPOTIFY_WORD.test(utterance);
}

async function playSpotify(context: PlaybackContext): Promise<PlaybackOutcome> {
  const app = context.spotifyApp ?? localSpotifyApp(context.env);
  if (!(await appIsRunning(app))) return { ok: false, text: EN.spotifyNotRunning };
  return startSpotify(app, context.utterance);
}

async function appIsRunning(app: SpotifyApp): Promise<boolean> {
  try {
    return await app.running();
  } catch {
    return false;
  }
}

async function startSpotify(app: SpotifyApp, utterance: string): Promise<PlaybackOutcome> {
  if (app.play === undefined) return { ok: false, text: EN.spotifyFailed };
  try {
    return acceptedSpotifyPlay(await app.play(utterance));
  } catch {
    return { ok: false, text: EN.spotifyFailed };
  }
}

function acceptedSpotifyPlay(value: SpotifyPlay | null): PlaybackOutcome {
  if (value === null) return { ok: false, text: EN.spotifyFailed };
  const title = textOf(value.subject?.title);
  const artist = textOf(value.subject?.artist);
  const text = textOf(value.text);
  if (text.length === 0 || (title.length === 0 && artist.length === 0)) {
    return { ok: false, text: EN.spotifyFailed };
  }
  return { ok: true, text, subject: { title, artist } };
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

async function playWebRadio(context: PlaybackContext): Promise<PlaybackOutcome> {
  const secrets = [...secretValues(context.env), ...context.protectedText];
  if (textContainsSecret(context.utterance, secrets)) return { ok: false, text: EN.failed };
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
    });
    if (picked.ok) return { ok: true, text: picked.text, subject: picked.subject, stationUrl: picked.stationUrl };
    if (!picked.fallThrough) return { ok: false, text: picked.text };
  }
  const heard = await answerStation({
    utterance: context.utterance,
    protectedText: context.protectedText,
    session: context.session,
    usedTokens: context.usedTokens,
    fetchImpl: context.fetchImpl,
    lookupHost: context.lookupHost,
  });
  if (heard.stationUrl === undefined || heard.subject === undefined) return { ok: false, text: heard.text };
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
