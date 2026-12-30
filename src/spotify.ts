import { spawn } from "node:child_process";

import { EN } from "./messages.ts";
import { envForLocalModels } from "./worker-env.ts";

export const SPOTIFY_QUERY_MAX = 120;

export type SpotifyAction =
  | { type: "spotify_play"; query: string }
  | { type: "spotify_stop" };

export type BotCallback = {
  text: string;
  action: SpotifyAction | null;
};

export type SpotifyPlayResult = "playing" | "missing" | "failed";

export type SpotifyControl = {
  play(query: string): Promise<SpotifyPlayResult>;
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
  'tell application "Spotify" to play track ("spotify:search:" & item 1 of argv)',
  "end run",
] as const;

const STOP_SCRIPT = 'tell application "Spotify" to pause';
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
  if (action.type !== "spotify_play") return null;
  if (!("query" in action) || typeof action.query !== "string") return null;
  const query = safeSpotifyQuery(action.query);
  if (query === null) return null;
  return { type: "spotify_play", query };
}

export function safeSpotifyQuery(raw: string): string | null {
  const query = raw.trim();
  if (query.length === 0 || query.length > SPOTIFY_QUERY_MAX) return null;
  if (!/\p{L}/u.test(query)) return null;
  for (const char of query) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return null;
  }
  if (query.includes("://")) return null;
  return query;
}

export function spotifyPlayCommand(query: string): { command: string; args: string[] } | null {
  const safe = safeSpotifyQuery(query);
  if (safe === null) return null;
  return {
    command: "osascript",
    args: ["-e", PLAY_SCRIPT[0], "-e", PLAY_SCRIPT[1], "-e", PLAY_SCRIPT[2], encodeURIComponent(safe)],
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
    play(query) {
      return playSpotify(env, query, spawnCommand);
    },
    stop() {
      return stopSpotify(env, spawnCommand);
    },
  };
}

export async function applySpotifyAction(
  reply: BotCallback,
  spotify: SpotifyControl | undefined,
): Promise<string> {
  if (reply.action === null || spotify === undefined) return reply.text;
  switch (reply.action.type) {
    case "spotify_stop":
      await spotify.stop();
      return reply.text;
    case "spotify_play": {
      const result = await spotify.play(reply.action.query);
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

async function playSpotify(
  env: NodeJS.ProcessEnv,
  query: string,
  spawnImpl: SpotifySpawn,
): Promise<SpotifyPlayResult> {
  const launch = spotifyPlayCommand(query);
  if (launch === null) return "failed";
  const childEnv = envForLocalModels(env);
  try {
    const started = await spawnImpl(launch.command, launch.args, childEnv);
    if (started.code !== 0) return "failed";
    const stateLaunch = spotifyStateCommand();
    for (let attempt = 0; attempt < CONFIRM_TRIES; attempt += 1) {
      const status = await spawnImpl(stateLaunch.command, stateLaunch.args, childEnv);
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
