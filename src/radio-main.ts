import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { AsyncQueue } from "./async-queue.ts";
import { captureCommand, playbackFileCommand, whenProcessExits } from "./audio.ts";
import { HOUSE_PORT, DEFAULT_HOUSE_URL, loadConfigFile, resolveConfig, type RadioConfig } from "./config.ts";
import { configuredEnv } from "./env.ts";
import { parseRadioArgs, reportedFailure } from "./cli.ts";
import { runDeviceLoop, type ServerFrame } from "./device-loop.ts";
import { benchPress, Lamp } from "./lamp.ts";
import { currentHouseLevel, scalePcm } from "./loudness.ts";
import { housePairingForServer } from "./admin/store.ts";
import { connectLocalHouse, decodeServerFrame, houseListeningLine, startHouseServer } from "./house-server.ts";
import { clearStoredNotes } from "./memory/open.ts";
import { startNightlyTasteJob } from "./music/nightly.ts";
import { openMusicLog, openTasteProfile, openTasteProposals } from "./music/open.ts";
import { EN } from "./messages.ts";
import { householdExtras } from "./household.ts";
import { houseCompleter } from "./reply.ts";
import { scrubSecrets } from "./secrets.ts";
import { openSearchSession, type SearchSession } from "./web-search.ts";
import { playStationFrame, setStationVolume, stopStationPlayback } from "./station.ts";
import { openHouseVoice, type VoiceReply } from "./voice-client.ts";
import { discardStderr } from "./worker-process.ts";
import { envForCapture, envForLocalModels, secretValues } from "./worker-env.ts";

export function closeRadio(stop: () => void): { line: string; exitCode: 1 } {
  stop();
  return { line: EN.audioMissing, exitCode: 1 };
}

export type CaptureGate = {
  held: boolean;
  ear: boolean;
  stopped: boolean;
  pauses: number;
  proc: ChildProcess | null;
  resume: (() => void) | null;
};

export type SignalHooks = {
  on(signal: "SIGINT" | "SIGTERM", listener: () => void): void;
  removeListener(signal: "SIGINT" | "SIGTERM", listener: () => void): void;
};

export function captureWanted(gate: { ear: boolean; held: boolean; stopped: boolean }): "wait" | "listen" | "stop" {
  if (gate.stopped) return "stop";
  if (!gate.ear || gate.held) return "wait";
  return "listen";
}

function pokeCapture(gate: CaptureGate): void {
  const resume = gate.resume;
  gate.resume = null;
  resume?.();
}

export function openEar(gate: CaptureGate): void {
  gate.ear = true;
  pokeCapture(gate);
}

export function closeEar(gate: CaptureGate): void {
  gate.ear = false;
  // An intentional stop counts as a pause. A reopen before the old child exits then starts again.
  gate.pauses += 1;
  const proc = gate.proc;
  if (proc !== null && proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM");
  pokeCapture(gate);
}

export function releaseRawMode(input: NodeJS.ReadStream): void {
  if (typeof input.setRawMode === "function") input.setRawMode(false);
}

function stopCaptureChild(gate: { stopped: boolean; proc: ChildProcess | null }): void {
  gate.stopped = true;
  const proc = gate.proc;
  if (proc !== null && proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM");
}

function shutRadioInput(gate: CaptureGate, input: NodeJS.ReadStream): void {
  releaseRawMode(input);
  stopCaptureChild(gate);
}

function holdCapture(gate: CaptureGate): Promise<void> {
  gate.pauses += 1;
  gate.held = true;
  const proc = gate.proc;
  if (proc === null || proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();
  return new Promise((resolveHold) => {
    const timer = setTimeout(resolveHold, 500);
    proc.once("close", () => {
      clearTimeout(timer);
      resolveHold();
    });
    proc.kill("SIGTERM");
  });
}

function releaseCapture(gate: CaptureGate): void {
  gate.held = false;
  pokeCapture(gate);
}

export async function* benchPresses(
  input: NodeJS.ReadStream,
  signal: (name: NodeJS.Signals) => void = (name) => {
    process.kill(process.pid, name);
  },
): AsyncGenerator<void> {
  if (!input.isTTY || typeof input.setRawMode !== "function") return;
  input.setRawMode(true);
  input.resume();
  try {
    for await (const chunk of input) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const kind = benchPress(bytes);
      if (kind === "stop") {
        releaseRawMode(input);
        signal("SIGINT");
        return;
      }
      if (kind === "press") yield;
    }
  } finally {
    releaseRawMode(input);
  }
}

function startCapture(device: string, env: NodeJS.ProcessEnv): ChildProcess {
  const capture = captureCommand(process.platform, device);
  return spawn(capture.command, capture.args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: envForCapture(env),
  });
}

export async function* captureFrames(
  device: string,
  env: NodeJS.ProcessEnv,
  gate: CaptureGate,
  start: (device: string, env: NodeJS.ProcessEnv) => ChildProcess = startCapture,
): AsyncGenerator<Buffer> {
  let failures = 0;
  while (!gate.stopped) {
    while (captureWanted(gate) === "wait") {
      await new Promise<void>((resolveHold) => {
        gate.resume = resolveHold;
      });
      gate.resume = null;
    }
    if (captureWanted(gate) !== "listen") return;
    const seen = gate.pauses;
    const mic = start(device, env);
    gate.proc = mic;
    discardStderr(mic);
    if (mic.stdout === null) return;
    let yielded = false;
    if (captureWanted(gate) === "listen" && gate.pauses === seen) {
      for await (const frame of framesFrom(mic.stdout)) {
        if (captureWanted(gate) !== "listen") break;
        yielded = true;
        failures = 0;
        yield frame;
      }
    }
    if (gate.proc === mic) gate.proc = null;
    if (mic.exitCode === null && mic.signalCode === null) mic.kill("SIGTERM");
    if (gate.stopped) return;
    if (captureWanted(gate) !== "listen" || gate.pauses !== seen) continue;
    if (yielded) return;
    failures += 1;
    if (failures >= 3) return;
    await new Promise((resolveWait) => {
      setTimeout(resolveWait, 200);
    });
  }
}

async function main(): Promise<void> {
  const args = parseRadioArgs(process.argv.slice(2));
  if (args.server) {
    await runServer();
    return;
  }
  await runDevice(args.audioDevice);
}

function oneLine(text: string): string {
  let spaced = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    spaced += code < 32 ? " " : char;
  }
  return spaced.replace(/ {2,}/g, " ").trim();
}

export function serverNote(kind: "Heard" | "Search" | "Reply", text: string, secrets: readonly string[]): string {
  const clean = oneLine(scrubSecrets(text, secrets));
  if (kind === "Reply") return clean;
  return `${kind}: ${clean}`;
}

export function notingSearch(
  session: SearchSession,
  secrets: readonly string[],
  write: (line: string) => void,
): SearchSession {
  return {
    async search(query) {
      const result = await session.search(query);
      const outcome = result.ok ? String(result.hits.length) : result.reason;
      write(`${serverNote("Search", query, secrets)} (${outcome})\n`);
      return result;
    },
  };
}

function turnSecrets(): string[] {
  return [...secretValues(process.env), ...householdExtras(resolve("data"), process.env).protectedText];
}

function loggedHouseReply<T extends { text: string }>(
  complete: (command: string, usedTokens: number) => Promise<T>,
  secrets: () => readonly string[],
): (command: string, usedTokens: number) => Promise<T> {
  return async (command, usedTokens) => {
    const hidden = secrets();
    process.stderr.write(`${serverNote("Heard", command, hidden)}\n`);
    const reply = await complete(command, usedTokens);
    process.stderr.write(`${serverNote("Reply", reply.text, hidden)}\n`);
    return reply;
  };
}

async function runServer(): Promise<void> {
  const config = loadRuntimeConfig(null);
  const host = houseBindHost(process.env);
  const port = readPort(process.env.RADIO_DAYS_PORT);
  const opened = await openHouseVoice(process.env);
  if (!opened.ok) {
    process.stderr.write(`${opened.text}\n`);
    process.exitCode = 1;
    return;
  }
  const voice = opened.voice;
  let musicLog: Awaited<ReturnType<typeof openMusicLog>>;
  let tasteProfile: Awaited<ReturnType<typeof openTasteProfile>>;
  let stopNightly = (): void => undefined;
  try {
    await clearStoredNotes(process.env);
    const secrets = secretValues(process.env);
    musicLog = await openMusicLog(process.env, undefined, undefined, { secrets });
    tasteProfile = await openTasteProfile(process.env, undefined, undefined, { secrets });
    if (musicLog !== null && tasteProfile !== null) {
      await tasteProfile.sync(await musicLog.list());
      const proposals = await openTasteProposals(process.env, undefined, undefined, { secrets });
      if (proposals !== null) {
        const fetchPage = (url: string, init?: RequestInit): Promise<Response> => fetch(url, init);
        const nightly = startNightlyTasteJob({
          log: musicLog,
          profile: tasteProfile,
          proposals,
          secrets,
          watch: {
            session: openSearchSession(process.env, fetchPage),
            fetchImpl: fetchPage,
          },
          warn: (line) => {
            process.stderr.write(`${line}\n`);
          },
        });
        stopNightly = nightly.stop;
      }
    }
  } catch (error) {
    stopNightly();
    voice.stop();
    throw error;
  }
  try {
    const house = await startHouseServer({
      host,
      port,
      pairingKey: process.env.RADIO_DAYS_PAIRING_KEY ?? "",
      pairingKeyHashForConnection: housePairingForServer(resolve("data"), process.env),
      transcribe: (pcm) => voice.transcribe(pcm),
      complete: loggedHouseReply(
        houseCompleter(
          config,
          process.env,
          resolve("data"),
          undefined,
          undefined,
          musicLog,
          tasteProfile,
          undefined,
          undefined,
          (session) => ({
            async search(query) {
              return notingSearch(session, turnSecrets(), (line) => {
                process.stderr.write(line);
              }).search(query);
            },
          }),
        ),
        turnSecrets,
      ),
      speak: async (text) => {
        const spoken = await voice.speak(text);
        return { pcm: scalePcm(spoken.pcm, currentHouseLevel()), sampleRateHz: spoken.sampleRateHz };
      },
      profile: tasteProfile,
    });
    process.stderr.write(`${houseListeningLine(house.url)}\n`);
    await new Promise(() => undefined);
  } catch (error) {
    stopNightly();
    voice.stop();
    throw error;
  }
}

async function runDevice(audioDevice: string | null): Promise<void> {
  const config = loadRuntimeConfig(audioDevice);
  const url = radioServerUrl(process.env);
  const socket = await connectLocalHouse(url, process.env.RADIO_DAYS_PAIRING_KEY ?? "");
  process.stderr.write(`${EN.pressTheButton}\n`);
  const lamp = new Lamp();
  const captureGate: CaptureGate = { held: false, ear: false, stopped: false, pauses: 0, proc: null, resume: null };
  let microphoneClosed = false;
  const endMicrophone = (): void => {
    if (microphoneClosed) return;
    microphoneClosed = true;
    stopCaptureChild(captureGate);
    releaseCapture(captureGate);
    const closed = closeRadio(() => {
      socket.close();
    });
    process.stderr.write(`${closed.line}\n`);
    process.exitCode = closed.exitCode;
  };
  const replies = socketFrames(socket);
  await guardDevice({
    gate: captureGate,
    raw: process.stdin,
    closeSocket: () => {
      if (microphoneClosed) return;
      microphoneClosed = true;
      socket.close();
    },
    run: () => runDeviceLoop({
      frames: captureFrames(config.audioDevice, process.env, captureGate),
      replies,
      presses: benchPresses(process.stdin),
      lamp,
      onListen: (line) => {
        process.stderr.write(`${line}\n`);
      },
      setEar: (open) => {
        if (open) openEar(captureGate);
        else closeEar(captureGate);
      },
      play: (audio) => playPcm(config.audioDevice, audio),
      holdInput: () => holdCapture(captureGate),
      releaseInput: () => {
        releaseCapture(captureGate);
      },
      onVolume: (level) => setStationVolume(level),
      onStation: async (url, volume) => {
        await playStationFrame(url, process.env, undefined, undefined, volume ?? currentHouseLevel());
      },
      onStop: () => {
        stopStationPlayback();
      },
      send: (frame) => {
        socket.send(JSON.stringify(frame));
      },
      close: () => {
        socket.close();
      },
      onLatency: (latencyMs) => {
        process.stderr.write(`${latencyMs}\n`);
      },
    }),
  });
  endMicrophone();
}

export async function guardDevice(input: {
  gate: CaptureGate;
  raw: NodeJS.ReadStream;
  run: () => Promise<void>;
  closeSocket: () => void;
  signals?: SignalHooks;
  raise?: (name: NodeJS.Signals) => void;
}): Promise<void> {
  const signals = input.signals ?? process;
  const raise = input.raise ?? ((name: NodeJS.Signals) => {
    process.kill(process.pid, name);
  });
  const onSignal = (name: NodeJS.Signals): void => {
    signals.removeListener("SIGINT", onSigint);
    signals.removeListener("SIGTERM", onSigterm);
    shutRadioInput(input.gate, input.raw);
    raise(name);
  };
  const onSigint = (): void => {
    onSignal("SIGINT");
  };
  const onSigterm = (): void => {
    onSignal("SIGTERM");
  };
  signals.on("SIGINT", onSigint);
  signals.on("SIGTERM", onSigterm);
  try {
    await input.run();
  } catch (error) {
    signals.removeListener("SIGINT", onSigint);
    signals.removeListener("SIGTERM", onSigterm);
    shutRadioInput(input.gate, input.raw);
    input.closeSocket();
    throw error;
  } finally {
    signals.removeListener("SIGINT", onSigint);
    signals.removeListener("SIGTERM", onSigterm);
  }
}

function loadRuntimeConfig(audioDevice: string | null): RadioConfig {
  const path = resolve("radio-days.config.json");
  const file = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {};
  const loaded = loadConfigFile(file);
  return audioDevice === null ? loaded : resolveConfig(audioDevice);
}

export function houseBindHost(env: NodeJS.ProcessEnv): string {
  return configuredEnv(env, "RADIO_DAYS_BIND_HOST") ?? "127.0.0.1";
}

export function radioServerUrl(env: NodeJS.ProcessEnv): string {
  return configuredEnv(env, "RADIO_DAYS_SERVER_URL") ?? DEFAULT_HOUSE_URL;
}

function readPort(value: string | undefined): number {
  if (value === undefined || value.trim().length === 0) return HOUSE_PORT;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65_535) throw new Error(EN.unknownArg);
  return parsed;
}

function socketFrames(socket: Awaited<ReturnType<typeof connectLocalHouse>>): AsyncIterable<ServerFrame> {
  const queue = new AsyncQueue<ServerFrame>();
  socket.addEventListener("message", (event) => {
    void textOf(event.data)
      .then((text) => {
        if (text === null) return;
        const frame = decodeServerFrame(text);
        if (frame !== null) queue.push(frame);
      })
      .catch(() => undefined);
  });
  const stop = (): void => {
    queue.close();
  };
  socket.addEventListener("close", stop);
  socket.addEventListener("error", stop);
  return queue;
}

async function textOf(data: unknown): Promise<string | null> {
  if (typeof data === "string") return data;
  if (data instanceof Blob) return data.text();
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  }
  return null;
}

async function* framesFrom(stream: NodeJS.ReadableStream): AsyncGenerator<Buffer> {
  const chunks: Buffer[] = [];
  let ended = false;
  let notify: (() => void) | null = null;
  stream.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
    notify?.();
  });
  const stop = (): void => {
    ended = true;
    notify?.();
  };
  stream.on("end", stop);
  stream.on("error", stop);
  while (!ended || chunks.length > 0) {
    if (chunks.length === 0) {
      await new Promise<void>((resolveWait) => {
        notify = resolveWait;
      });
      notify = null;
      continue;
    }
    const chunk = chunks.shift();
    if (chunk !== undefined) yield chunk;
  }
}

async function playPcm(device: string, audio: VoiceReply): Promise<number> {
  const file = join(tmpdir(), `radio-days-${randomBytes(8).toString("hex")}.raw`);
  await writeFile(file, audio.pcm, { flag: "wx" });
  try {
    try {
      return await playFile(device, audio.sampleRateHz, file);
    } catch {
      return await playFile(device, audio.sampleRateHz, file);
    }
  } finally {
    await rm(file, { force: true });
  }
}

async function playFile(device: string, sampleRateHz: number, file: string): Promise<number> {
  const playback = playbackFileCommand(process.platform, device, sampleRateHz, file);
  const child = spawn(playback.command, playback.args, {
    stdio: "ignore",
    env: envForLocalModels(process.env),
  });
  const firstByteAt = Date.now();
  await whenProcessExits(child);
  return firstByteAt;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isDirectRun()) {
  main().catch((error: unknown) => {
    process.stderr.write(`${reportedFailure(error)}\n`);
    process.exitCode = 1;
  });
}
