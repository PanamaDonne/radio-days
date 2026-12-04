import { spawn, type ChildProcess } from "node:child_process";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { stationUrlAllowed } from "./admin/state.ts";
import { isHouseAddress, normalizeHost } from "./local-url.ts";
import { EN } from "./messages.ts";
import { scrubError } from "./secrets.ts";
import { mentionsRadio, nameMatches } from "./tool-choice.ts";
import { envForLocalModels } from "./worker-env.ts";

export const STREAM_TIMEOUT_MS = 8_000;

export type Station = { name: string; url: string };

export const CURATED_STATIONS: readonly Station[] = [
  { name: "P1", url: "https://http-live.sr.se/p1-mp3-192" },
  { name: "P2", url: "https://http-live.sr.se/p2-mp3-192" },
  { name: "P3", url: "https://http-live.sr.se/p3-mp3-192" },
];

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;
type StationProcess = { kill: () => void; on: (event: "error", listener: () => void) => void };
type StationSpawn = (command: string, args: readonly string[], env: NodeJS.ProcessEnv) => StationProcess;

export type StationLookup = (hostname: string) => Promise<readonly string[]>;

let current: StationProcess | null = null;

export function allowedStationUrl(url: string, favourites: readonly Station[]): boolean {
  if (!stationUrlAllowed(url)) return false;
  if (CURATED_STATIONS.some((station) => station.url === url)) return true;
  return favourites.some((station) => station.url === url && stationUrlAllowed(station.url));
}

export function resolveStation(utterance: string, favourites: readonly Station[]): Station | null {
  const saved = favourites.filter((station) => stationUrlAllowed(station.url));
  if (!mentionsRadio(utterance, saved.map((station) => station.name))) return null;
  const favourite = longestMatch(utterance, saved);
  if (favourite !== null) return favourite;
  const curated = longestMatch(utterance, CURATED_STATIONS);
  if (curated !== null) return curated;
  if (/\b(?:radio|station|music)\b/i.test(utterance)) return saved[0] ?? CURATED_STATIONS[0] ?? null;
  return null;
}

export function stationPlayCommand(url: string): { command: string; args: string[] } {
  return {
    command: "mpv",
    args: ["--no-config", "--no-video", "--really-quiet", "--ytdl=no", "--load-scripts=no", "--", url],
  };
}

export function startStationPlayer(url: string, env: NodeJS.ProcessEnv, spawnImpl: StationSpawn = launchStation): boolean {
  if (!stationUrlAllowed(url)) return false;
  const launch = stationPlayCommand(url);
  current?.kill();
  const child = spawnImpl(launch.command, launch.args, envForLocalModels(env));
  child.on("error", () => undefined);
  current = child;
  return true;
}

export async function playStationFrame(
  url: string,
  env: NodeJS.ProcessEnv = process.env,
  spawnImpl: StationSpawn = launchStation,
  lookupHost: StationLookup = defaultLookup,
): Promise<boolean> {
  if (!(await stationResolvesPublic(url, lookupHost))) return false;
  return startStationPlayer(url, env, spawnImpl);
}

export async function stationResolvesPublic(url: string, lookupHost: StationLookup = defaultLookup): Promise<boolean> {
  if (!stationUrlAllowed(url)) return false;
  const host = normalizeHost(new URL(url).hostname);
  if (isIP(host) !== 0) return true;
  let addresses: readonly string[];
  try {
    addresses = await lookupHost(new URL(url).hostname);
  } catch {
    return false;
  }
  if (addresses.length === 0) return false;
  return addresses.every((address) => !isHouseAddress(address));
}

export async function answerStation(input: {
  utterance: string;
  favourites: readonly Station[];
  usedTokens: number;
  fetchImpl: FetchImpl;
  lookupHost?: StationLookup;
}): Promise<{ text: string; calledModel: false; usedTokens: number; stationUrl?: string }> {
  const station = resolveStation(input.utterance, input.favourites);
  if (station === null || !allowedStationUrl(station.url, input.favourites)) {
    return { text: EN.stationMissing, calledModel: false, usedTokens: input.usedTokens };
  }
  const opened = await openStream(station.url, input.fetchImpl, input.lookupHost ?? defaultLookup);
  if (!opened.ok) return { text: EN.stationFailed, calledModel: false, usedTokens: input.usedTokens };
  return {
    text: playingLine(station.name, opened.metadata),
    calledModel: false,
    usedTokens: input.usedTokens,
    stationUrl: station.url,
  };
}

function playingLine(name: string, metadata: string): string {
  const title = clip(name, 80);
  const heard = clip(metadata, 80);
  if (heard.length === 0) return `Playing ${title}.`;
  return `Playing ${title}. The stream says ${heard}.`;
}

async function openStream(
  url: string,
  fetchImpl: FetchImpl,
  lookupHost: StationLookup,
): Promise<{ ok: true; metadata: string } | { ok: false }> {
  if (!(await stationResolvesPublic(url, lookupHost))) return { ok: false };
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { "Icy-MetaData": "1" },
      redirect: "manual",
      signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
    });
  } catch (error) {
    void scrubError(error, [], EN.stationFailed);
    return { ok: false };
  }
  if ((response.status >= 300 && response.status < 400) || (response.url !== "" && !stationUrlAllowed(response.url))) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false };
  }
  const metadata = response.headers.get("icy-name") ?? "";
  await response.body?.cancel().catch(() => undefined);
  if (!response.ok) return { ok: false };
  return { ok: true, metadata };
}

async function defaultLookup(hostname: string): Promise<readonly string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

function longestMatch(utterance: string, stations: readonly Station[]): Station | null {
  const matches = stations.filter((station) => nameMatches(utterance, station.name));
  matches.sort((left, right) => right.name.length - left.name.length);
  return matches[0] ?? null;
}

function launchStation(command: string, args: readonly string[], env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(command, args, {
    stdio: "ignore",
    env: env,
  });
}

function clip(value: string, max: number): string {
  let spaced = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    spaced += code >= 32 && code !== 127 ? char : " ";
  }
  const cleaned = spaced.replace(/\s+/g, " ").trim();
  if (cleaned.length <= max) return cleaned;
  return cleaned.slice(0, max).trim();
}
