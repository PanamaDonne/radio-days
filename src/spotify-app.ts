import { spawn } from "node:child_process";

import { catalogArtistsMatch } from "./music/catalog-artist.ts";
import { foldText, plainText, textContainsSecret } from "./music/plain-text.ts";
import { catalogTitlesMatch, showNameContains } from "./spotify-link.ts";
import { envForLocalModels, secretValues } from "./worker-env.ts";

export type SpotifyPlay = {
  text: string;
  subject: { title: string; artist: string };
};

export type SpotifyTarget = {
  uri: string;
  title: string;
  artist: string;
};

export type SpotifyApp = {
  running(): Promise<boolean>;
  play?(target: SpotifyTarget): Promise<SpotifyPlay | null>;
  reachesRadio?(): Promise<boolean>;
  pause?(): Promise<void>;
  volume?(level: number): Promise<boolean>;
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

const URI = /^spotify:(?:album|artist|track|episode|show):[A-Za-z0-9]{22}$/;

function spotifyRunningCommand(): { command: string; args: string[] } {
  return { command: "osascript", args: ["-e", 'application "Spotify" is running'] };
}

export function spotifyPlayCommand(uri: string): { command: string; args: string[] } | null {
  if (!URI.test(uri)) return null;
  return {
    command: "osascript",
    args: ["-e", "on run argv", "-e", 'tell application "Spotify" to play track (item 1 of argv)', "-e", "end run", uri],
  };
}

export function spotifyStatusCommand(): { command: string; args: string[] } {
  return {
    command: "osascript",
    args: [
      "-e",
      'tell application "Spotify"',
      "-e",
      'set sep to character id 31',
      "-e",
      'set state to player state as string',
      "-e",
      'if state is not "playing" and state is not "paused" then return "stopped"',
      "-e",
      'return state & sep & (name of current track) & sep & (album of current track) & sep & (artist of current track) & sep & (id of current track)',
      "-e",
      "end tell",
    ],
  };
}

export function spotifyPauseCommand(): { command: string; args: string[] } {
  return { command: "osascript", args: ["-e", 'tell application "Spotify" to pause'] };
}

export function spotifyVolumeCommand(level: number): { command: string; args: string[] } | null {
  if (!Number.isInteger(level) || level < 0 || level > 100) return null;
  return { command: "osascript", args: ["-e", `tell application "Spotify" to set sound volume to ${level}`] };
}

export function spotifyOutputCommand(): { command: string; args: string[] } {
  return { command: "system_profiler", args: ["SPAudioDataType"] };
}

export function localSpotifyApp(env: NodeJS.ProcessEnv, spawnImpl?: SpotifySpawn): SpotifyApp {
  const spawnCommand = spawnImpl ?? spawnSpotifyCommand;
  return {
    running() {
      return spotifyAppIsRunning(env, spawnCommand);
    },
    play(target) {
      return spotifyPlay(env, target, spawnCommand);
    },
    reachesRadio() {
      return spotifyReachesRadio(env, spawnCommand);
    },
    pause() {
      return spotifyPause(env, spawnCommand);
    },
    volume(next) {
      return spotifySetVolume(env, next, spawnCommand);
    },
  };
}

export async function spotifySetVolume(
  env: NodeJS.ProcessEnv,
  level: number,
  spawnImpl: SpotifySpawn = spawnSpotifyCommand,
): Promise<boolean> {
  const launch = spotifyVolumeCommand(level);
  if (launch === null) return false;
  try {
    const result = await spawnImpl(launch.command, launch.args, envForLocalModels(env));
    return result.code === 0;
  } catch {
    return false;
  }
}

export async function spotifyAppIsRunning(
  env: NodeJS.ProcessEnv,
  spawnImpl: SpotifySpawn = spawnSpotifyCommand,
): Promise<boolean> {
  const launch = spotifyRunningCommand();
  try {
    const result = await spawnImpl(launch.command, launch.args, envForLocalModels(env));
    return result.code === 0 && result.stdout.trim() === "true";
  } catch {
    return false;
  }
}

export async function spotifyPlay(
  env: NodeJS.ProcessEnv,
  target: SpotifyTarget,
  spawnImpl: SpotifySpawn = spawnSpotifyCommand,
): Promise<SpotifyPlay | null> {
  const launch = spotifyPlayCommand(target.uri);
  if (launch === null) return null;
  const childEnv = envForLocalModels(env);
  const secrets = secretValues(env);
  try {
    const started = await spawnImpl(launch.command, launch.args, childEnv);
    if (textContainsSecret(started.stdout, secrets)) {
      if (started.code === 0 || started.code === null) await pausePlayed(env, spawnImpl);
      return null;
    }
    const names = await confirmedAfterPlay(target, childEnv, spawnImpl, secrets);
    if (names === null) {
      if (started.code === 0 || started.code === null) await pausePlayed(env, spawnImpl);
      return null;
    }
    return { text: "", subject: names };
  } catch {
    return null;
  }
}

// Spotify can accept the album before AppleScript returns, and the player state can lag behind that.
const CONFIRM_TRIES = 8;
const CONFIRM_GAP_MS = 250;

async function confirmedAfterPlay(
  target: SpotifyTarget,
  env: NodeJS.ProcessEnv,
  spawnImpl: SpotifySpawn,
  secrets: readonly string[],
): Promise<{ title: string; artist: string } | null> {
  const statusLaunch = spotifyStatusCommand();
  const tries = target.uri.includes(":episode:") || target.uri.includes(":show:") ? CONFIRM_TRIES + 6 : CONFIRM_TRIES;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const status = await spawnImpl(statusLaunch.command, statusLaunch.args, env);
    const names = confirmedSubject(target, status, secrets);
    if (names !== null) return names;
    if (attempt + 1 < tries) await delay(CONFIRM_GAP_MS);
  }
  return null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function spotifyReachesRadio(
  env: NodeJS.ProcessEnv,
  spawnImpl: SpotifySpawn = spawnSpotifyCommand,
): Promise<boolean> {
  const childEnv = envForLocalModels(env);
  const secrets = secretValues(env);
  try {
    const statusLaunch = spotifyStatusCommand();
    const status = await spawnImpl(statusLaunch.command, statusLaunch.args, childEnv);
    if (!isPlaying(status, secrets)) return false;
    const report = await spawnImpl(spotifyOutputCommand().command, spotifyOutputCommand().args, childEnv);
    if (report.code !== 0 || textContainsSecret(report.stdout, secrets)) return false;
    const current = defaultOutputDevice(report.stdout);
    if (current === null) return false;
    const sink = (env.RADIO_DAYS_RADIO_SINK ?? "").trim();
    // An unset sink means this Mac's current output is the radio's speaker.
    if (sink.length === 0) return true;
    if (textContainsSecret(sink, secrets)) return false;
    return foldText(current) === foldText(sink);
  } catch {
    return false;
  }
}

export async function spotifyPause(env: NodeJS.ProcessEnv, spawnImpl: SpotifySpawn = spawnSpotifyCommand): Promise<void> {
  const launch = spotifyPauseCommand();
  try {
    await spawnImpl(launch.command, launch.args, envForLocalModels(env));
  } catch {
    return;
  }
}

export function defaultOutputDevice(report: string): string | null {
  let current = "";
  for (const line of report.split(/\r?\n/)) {
    const header = /^(\s*)([^:\s].*?):\s*$/.exec(line);
    if (header !== null) {
      const name = header[2]?.trim() ?? "";
      if (name !== "Audio" && name !== "Devices") current = name;
      continue;
    }
    if (/Default Output Device:\s*Yes\b/.test(line) && current.length > 0) return current;
  }
  return null;
}

function pausePlayed(env: NodeJS.ProcessEnv, spawnImpl: SpotifySpawn): Promise<void> {
  return spotifyPause(env, spawnImpl);
}

function isPlaying(result: SpotifyCommandResult, secrets: readonly string[]): boolean {
  if (result.code !== 0 || textContainsSecret(result.stdout, secrets)) return false;
  return result.stdout.trim().split("\u001f")[0] === "playing";
}

function playerStateReady(state: string, target: SpotifyTarget): boolean {
  if (state === "playing") return true;
  if (target.uri.includes(":episode:") || target.uri.includes(":show:")) {
    return state === "paused" || state === "stopped";
  }
  return false;
}

function confirmedSubject(
  target: SpotifyTarget,
  result: SpotifyCommandResult,
  secrets: readonly string[],
): { title: string; artist: string } | null {
  if (result.code !== 0 || textContainsSecret(result.stdout, secrets)) return null;
  const parts = result.stdout.trim().split("\u001f");
  const state = parts[0] ?? "";
  if (!playerStateReady(state, target)) return null;
  const now = {
    track: plainText(parts[1] ?? ""),
    album: plainText(parts[2] ?? ""),
    artist: plainText(parts[3] ?? ""),
    id: plainText(parts[4] ?? ""),
  };
  if (!sameItem(target, now)) return null;
  const kind = target.uri.split(":")[1];
  const title = kind === "track" || kind === "episode" ? now.track : kind === "artist" || kind === "show" ? now.artist || now.album : now.album;
  if (title.length === 0) return null;
  return { title, artist: now.artist };
}

function sameItem(target: SpotifyTarget, now: { track: string; album: string; artist: string; id: string }): boolean {
  const kind = target.uri.split(":")[1];
  if (kind === "track") {
    if (target.title.trim().length === 0 && target.artist.trim().length > 0) {
      return sameId(now.id, target.uri) || catalogArtistsMatch(target.artist, now.artist);
    }
    return sameId(now.id, target.uri) || sameName(now.track, target.title);
  }
  if (kind === "episode") {
    if (sameId(now.id, target.uri)) return true;
    if (target.title.trim().length === 0 && target.artist.trim().length > 0) {
      return catalogArtistsMatch(target.artist, now.artist);
    }
    if (sameName(now.track, target.title)) return true;
    if (target.artist.length > 0 && catalogArtistsMatch(target.artist, now.artist)) return true;
    if (target.title.length > 0 && (showNameContains(target.title, now.artist) || showNameContains(target.title, now.track))) return true;
    return false;
  }
  if (kind === "artist") return sameName(now.artist, target.artist) || sameName(now.artist, target.title);
  if (kind === "show") {
    return (
      showNamed(now.artist, target.title) ||
      showNamed(now.album, target.title) ||
      showNamed(now.artist, target.artist) ||
      showNamed(now.album, target.artist)
    );
  }
  if (kind === "album") return sameAlbum(now.album, target.title);
  return false;
}

function sameAlbum(playing: string, requested: string): boolean {
  return catalogTitlesMatch(playing, requested);
}

function sameId(playingId: string, uri: string): boolean {
  const id = uri.split(":")[2] ?? "";
  if (id.length !== 22) return false;
  return foldText(playingId).includes(foldText(id));
}

function showNamed(playing: string, requested: string): boolean {
  if (sameName(playing, requested)) return true;
  if (foldText(plainText(playing)).length < 6) return false;
  return sameName(requested, playing);
}

function sameName(playing: string, requested: string): boolean {
  const left = foldText(plainText(playing));
  const right = foldText(plainText(requested));
  if (left.length === 0 || right.length === 0) return false;
  if (left === right) return true;
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(right)}(?:[^\\p{L}\\p{N}]|$)`, "u").test(left);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function commandTimeout(command: string, args: readonly string[]): number {
  if (command === "system_profiler") return 8_000;
  if (args.some((part) => part.includes("play track"))) return 8_000;
  return 3_000;
}

function stdoutCap(command: string): number {
  if (command === "system_profiler") return 65_536;
  if (command === "osascript") return 1_024;
  return 32;
}

function spawnSpotifyCommand(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<SpotifyCommandResult> {
  const childEnv = envForLocalModels(env);
  const cap = stdoutCap(command);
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
      env: childEnv,
      timeout: commandTimeout(command, args),
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > cap) {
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
