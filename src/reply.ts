import type { RadioConfig } from "./config.ts";
import { hearWithModel, type Heard, type HeardResult } from "./heard.ts";
import { householdExtras } from "./household.ts";
import { spokenVolume } from "./loudness.ts";
import { EN } from "./messages.ts";
import { textContainsSecret } from "./music/plain-text.ts";
import type { MusicLog } from "./music/log.ts";
import type { TasteProfile } from "./music/taste.ts";
import { playRequest, stopMusicPlayback, type PlaybackSetup } from "./playback.ts";
import { speechLeavesHouse, type SpeechHop } from "./privacy-gate.ts";
import { completeChat } from "./provider.ts";
import { speechForTurn } from "./speech.ts";
import type { StationLookup } from "./station.ts";
import { openSearchSession, type SearchSession } from "./web-search.ts";

export type Hear = (utterance: string) => Promise<Heard | HeardResult> | Heard | HeardResult;

export type ReplyGate = {
  speech?: SpeechHop;
  search?: SearchSession;
  protectedText?: readonly string[];
  lookupHost?: StationLookup;
  musicLog?: MusicLog | null;
  taste?: TasteProfile | null;
  playback?: PlaybackSetup;
  hear?: Hear;
  adjustVolume?: (direction: "up" | "down") => Promise<void>;
};

type Spoken = {
  text: string;
  calledModel: boolean;
  usedTokens: number;
  stationUrl?: string;
  startedUrl?: string;
  stopped?: boolean;
};

type HouseExtras = Pick<ReplyGate, "protectedText" | "search">;

export async function replyTo(
  command: string,
  config: RadioConfig,
  usedTokens: number,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  gate: ReplyGate = {},
): Promise<Spoken> {
  const speech = speechForTurn(env, gate.speech);
  if (!speech.ok) return { text: speech.text, calledModel: false, usedTokens };
  if (speechLeavesHouse(speech.hop)) return { text: EN.speechRemote, calledModel: false, usedTokens };
  const protectedText = gate.protectedText ?? [];
  if (textContainsSecret(command, protectedText)) return { text: EN.failed, calledModel: false, usedTokens };
  const interpretation = await interpret(command, config, usedTokens, env, fetchImpl, gate);
  if (!interpretation.calledModel && interpretation.text.length > 0 && interpretation.heard.action === "refuse") {
    return { text: interpretation.text, calledModel: false, usedTokens: interpretation.usedTokens };
  }
  return dispatch(command, interpretation.heard, interpretation.calledModel, interpretation.usedTokens, config, env, fetchImpl, gate);
}

async function interpret(
  command: string,
  config: RadioConfig,
  usedTokens: number,
  env: NodeJS.ProcessEnv,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  gate: ReplyGate,
): Promise<HeardResult> {
  if (gate.hear === undefined) return hearWithModel({ utterance: command, config, usedTokens, env, fetchImpl, lookupHost: gate.lookupHost });
  const heard = await gate.hear(command);
  if ("heard" in heard && "calledModel" in heard) return heard;
  return { heard, calledModel: false, usedTokens, text: "" };
}

async function dispatch(
  command: string,
  heard: Heard,
  calledModel: boolean,
  usedTokens: number,
  config: RadioConfig,
  env: NodeJS.ProcessEnv,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  gate: ReplyGate,
): Promise<Spoken> {
  switch (heard.action) {
    case "stop":
      await stopMusicPlayback({ env, spotifyApp: gate.playback?.spotifyApp });
      return { text: EN.playbackStopped, calledModel, usedTokens, stopped: true };
    case "volume": {
      if (heard.direction !== "up" && heard.direction !== "down") {
        return { text: EN.failed, calledModel, usedTokens };
      }
      await gate.adjustVolume?.(heard.direction);
      return { text: heard.direction === "up" ? EN.volumeUp : EN.volumeDown, calledModel, usedTokens };
    }
    case "chat":
      return complete(command, config, usedTokens, env, fetchImpl);
    case "refuse":
      return { text: EN.failed, calledModel, usedTokens };
    case "album":
    case "track":
    case "podcast":
    case "station":
    case "search":
    case "hold":
      return play(command, heard, calledModel, usedTokens, env, fetchImpl, gate);
    default: {
      const unreachable: never = heard.action;
      return unreachable;
    }
  }
}

function play(
  command: string,
  heard: Heard,
  calledModel: boolean,
  usedTokens: number,
  env: NodeJS.ProcessEnv,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  gate: ReplyGate,
): Promise<Spoken> {
  return playRequest({
    utterance: command,
    protectedText: gate.protectedText ?? [],
    session: gate.search ?? openSearchSession(env, fetchImpl),
    usedTokens,
    fetchImpl,
    lookupHost: gate.lookupHost,
    musicLog: gate.musicLog,
    taste: gate.taste,
    env,
    setup: gate.playback,
    heard,
  }).then((played) => ({ ...played, calledModel }));
}

export function serverComplete(
  config: RadioConfig,
  env: NodeJS.ProcessEnv,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  extra: HouseExtras | (() => HouseExtras) = {},
  lookupHost?: StationLookup,
  musicLog: MusicLog | null = null,
  taste: TasteProfile | null = null,
  hear?: Hear,
  adjustVolume?: (direction: "up" | "down") => Promise<void>,
  wrapSearch?: (session: SearchSession) => SearchSession,
  playback?: PlaybackSetup,
): (command: string, usedTokens: number) => Promise<Spoken> {
  const opened = openSearchSession(env, fetchImpl);
  const search = wrapSearch === undefined ? opened : wrapSearch(opened);
  return (command, usedTokens) => {
    const gate = typeof extra === "function" ? extra() : extra;
    return replyTo(command, config, usedTokens, env, fetchImpl, {
      search: gate.search ?? search,
      protectedText: gate.protectedText,
      lookupHost,
      musicLog,
      taste,
      hear,
      adjustVolume,
      playback,
    });
  };
}

export function houseCompleter(
  config: RadioConfig,
  env: NodeJS.ProcessEnv,
  dataDir: string,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  lookupHost?: StationLookup,
  musicLog: MusicLog | null = null,
  taste: TasteProfile | null = null,
  hear?: Hear,
  adjustVolume: (direction: "up" | "down") => Promise<void> = async (direction) => {
    await spokenVolume(direction, env);
  },
  wrapSearch?: (session: SearchSession) => SearchSession,
  playback?: PlaybackSetup,
): (command: string, usedTokens: number) => Promise<Spoken> {
  return serverComplete(config, env, fetchImpl, () => householdExtras(dataDir, env), lookupHost, musicLog, taste, hear, adjustVolume, wrapSearch, playback);
}

async function complete(
  command: string,
  config: RadioConfig,
  usedTokens: number,
  env: NodeJS.ProcessEnv,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<Spoken> {
  const result = await completeChat({
    apiKey: env.RADIO_DAYS_API_KEY ?? "",
    baseUrl: env.RADIO_DAYS_PROVIDER_BASE_URL ?? "",
    model: env.RADIO_DAYS_MODEL ?? "",
    providerId: env.RADIO_DAYS_PROVIDER_ID ?? config.providerId,
    userText: command,
    tokenCap: config.tokenCap,
    usedTokens,
    fetchImpl,
  });
  return { text: result.text, calledModel: result.calledModel, usedTokens: result.usedTokens };
}
