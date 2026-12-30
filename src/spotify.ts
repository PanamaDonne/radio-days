import { spawn } from "node:child_process";

import { EN } from "./messages.ts";
import { envForLocalModels } from "./worker-env.ts";

const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;
const SPOTIFY_URI = /^spotify:(track|album|artist|playlist):([A-Za-z0-9]{22})$/;

export type SpotifyKind = "track" | "album" | "artist" | "playlist";

export type SpotifyAction =
  | { type: "spotify_play"; uri: string }
  | { type: "spotify_stop" }
  | { type: "spotify_pause" };

export type BotCallback = {
  text: string;
  action: SpotifyAction | null;
};

export type SpotifyPlayResult = "playing" | "missing" | "failed";

export type SpotifyControl = {
  play(uri: string, signal?: AbortSignal): Promise<SpotifyPlayResult>;
  stop(): Promise<void>;
};

export type SpotifyCommandResult = {
  code: number | null;
  stdout: string;
};

export type SpotifySpawn = (
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) => Promise<SpotifyCommandResult>;

const PLAY_SCRIPT = [
  "on run argv",
  'tell application "Spotify" to play track (item 1 of argv)',
  "end run",
] as const;

const STOP_SCRIPT = 'if application "Spotify" is running then tell application "Spotify" to pause';
const STATE_SCRIPT = 'tell application "Spotify" to player state as string';

const CONFIRM_TRIES = 8;
const CONFIRM_GAP_MS = 250;
const COMMAND_TIMEOUT_MS = 8_000;
const STDOUT_CAP = 1_024;

export function readSpotifyAction(payload: unknown): SpotifyAction | null {
  if (typeof payload !== "object" || payload === null || !("action" in payload)) return null;
  const action = payload.action;
  if (typeof action !== "object" || action === null || !("type" in action) || typeof action.type !== "string") {
    return null;
  }
  if (action.type === "spotify_stop") return { type: "spotify_stop" };
  if (action.type === "spotify_pause") return { type: "spotify_pause" };
  if (action.type !== "spotify_play") return null;
  if (!("uri" in action) || typeof action.uri !== "string") return null;
  const uri = normalizeSpotifyUri(action.uri);
  if (uri === null) return null;
  return { type: "spotify_play", uri };
}

export function normalizeSpotifyUri(raw: string): string | null {
  const value = raw.trim();
  const direct = SPOTIFY_URI.exec(value);
  if (direct !== null) return `spotify:${direct[1]}:${direct[2]}`;
  return uriFromOpenSpotifyUrl(value);
}

export function spotifyPlayCommand(uri: string): { command: string; args: string[] } | null {
  const safe = normalizeSpotifyUri(uri);
  if (safe === null) return null;
  return {
    command: "osascript",
    args: ["-e", PLAY_SCRIPT[0], "-e", PLAY_SCRIPT[1], "-e", PLAY_SCRIPT[2], safe],
  };
}

export function spotifyStopCommand(): { command: string; args: string[] } {
  return { command: "osascript", args: ["-e", STOP_SCRIPT] };
}

export function spotifyStateCommand(): { command: string; args: string[] } {
  return { command: "osascript", args: ["-e", STATE_SCRIPT] };
}

export function localSpotify(env: NodeJS.ProcessEnv, spawnImpl?: SpotifySpawn): SpotifyControl {
  const spawnCommand = spawnImpl ?? spawnSpotifyCommand;
  return {
    play(uri, signal) {
      return playSpotify(env, uri, spawnCommand, signal);
    },
    stop() {
      return stopSpotify(env, spawnCommand);
    },
  };
}

export async function applySpotifyAction(
  reply: BotCallback,
  spotify: SpotifyControl | undefined,
  signal?: AbortSignal,
): Promise<string> {
  if (reply.action === null || spotify === undefined) return reply.text;
  switch (reply.action.type) {
    case "spotify_stop":
    case "spotify_pause":
      if (signal?.aborted) return reply.text;
      await spotify.stop();
      return reply.text;
    case "spotify_play": {
      if (signal?.aborted) return reply.text;
      const result = await spotify.play(reply.action.uri, signal);
      if (signal?.aborted) {
        await spotify.stop();
        return reply.text;
      }
      switch (result) {
        case "playing":
          return reply.text;
        case "missing":
          return EN.spotifyMissing;
        case "failed":
          return EN.spotifyFailed;
        default: {
          const unreachable: never = result;
          return unreachable;
        }
      }
    }
    default: {
      const unreachable: never = reply.action;
      return unreachable;
    }
  }
}

function uriFromOpenSpotifyUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.hostname !== "open.spotify.com") return null;
  const parts = url.pathname.split("/").filter((part) => part.length > 0);
  const offset = parts[0]?.startsWith("intl-") === true ? 1 : 0;
  if (parts.length !== offset + 2) return null;
  const kind = parts[offset];
  const id = parts[offset + 1];
  if (kind === undefined || id === undefined) return null;
  if (!isSpotifyKind(kind) || !SPOTIFY_ID.test(id)) return null;
  return `spotify:${kind}:${id}`;
}

function isSpotifyKind(value: string): value is SpotifyKind {
  return value === "track" || value === "album" || value === "artist" || value === "playlist";
}

async function playSpotify(
  env: NodeJS.ProcessEnv,
  uri: string,
  spawnImpl: SpotifySpawn,
  signal?: AbortSignal,
): Promise<SpotifyPlayResult> {
  const launch = spotifyPlayCommand(uri);
  if (launch === null) return "failed";
  if (signal?.aborted) return "failed";
  const childEnv = envForLocalModels(env);
  try {
    const started = await spawnImpl(launch.command, launch.args, childEnv);
    if (signal?.aborted) return "failed";
    if (started.code !== 0) return "failed";
    const stateLaunch = spotifyStateCommand();
    for (let attempt = 0; attempt < CONFIRM_TRIES; attempt += 1) {
      if (signal?.aborted) return "failed";
      const status = await spawnImpl(stateLaunch.command, stateLaunch.args, childEnv);
      if (signal?.aborted) return "failed";
      if (status.code === 0 && status.stdout.trim() === "playing") return "playing";
      if (attempt + 1 < CONFIRM_TRIES) await delay(CONFIRM_GAP_MS);
    }
    return "missing";
  } catch {
    return "failed";
  }
}

async function stopSpotify(env: NodeJS.ProcessEnv, spawnImpl: SpotifySpawn): Promise<void> {
  const launch = spotifyStopCommand();
  try {
    await spawnImpl(launch.command, launch.args, envForLocalModels(env));
  } catch {
    return;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function spawnSpotifyCommand(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<SpotifyCommandResult> {
  return new Promise((resolve) => {
    const stdout: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      resolve({ code, stdout: Buffer.concat(stdout).toString("utf8") });
    };
    const child = spawn(command, [...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: env,
      timeout: COMMAND_TIMEOUT_MS,
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > STDOUT_CAP) {
        stdout.length = 0;
        child.kill();
        finish(null);
        return;
      }
      stdout.push(chunk);
    });
    child.stderr?.on("data", () => undefined);
    child.once("error", () => finish(null));
    child.once("close", (code) => finish(code));
  });
}
