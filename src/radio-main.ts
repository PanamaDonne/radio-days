import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { AsyncQueue } from "./async-queue.ts";
import { captureCommand, playbackCommand, watchMicrophone, whenPlayerExits } from "./audio.ts";
import { HOUSE_PORT, DEFAULT_HOUSE_URL, loadConfigFile, resolveConfig, type RadioConfig } from "./config.ts";
import { configuredEnv } from "./env.ts";
import { parseRadioArgs, reportedFailure } from "./cli.ts";
import { runDeviceLoop, type ServerFrame } from "./device-loop.ts";
import { Lamp } from "./lamp.ts";
import { housePairingForServer } from "./admin/store.ts";
import { connectLocalHouse, decodeServerFrame, houseListeningLine, startHouseServer } from "./house-server.ts";
import { clearStoredNotes } from "./memory/open.ts";
import { startNightlyTasteJob } from "./music/nightly.ts";
import { openMusicLog, openTasteProfile, openTasteProposals } from "./music/open.ts";
import { EN } from "./messages.ts";
import { openUnpromptedSpeech } from "./unprompted.ts";
import { houseCompleter } from "./reply.ts";
import { playStationFrame, stopStationPlayback } from "./station.ts";
import { openHouseVoice, type VoiceReply } from "./voice-client.ts";
import { startWake } from "./wake-client.ts";
import { wakeCutoff, writeWakeDebug } from "./wake.ts";
import { discardStderr } from "./worker-process.ts";
import { envForCapture, envForLocalModels, secretValues } from "./worker-env.ts";

export function closeRadio(stop: () => void): { line: string; exitCode: 1 } {
  stop();
  return { line: EN.audioMissing, exitCode: 1 };
}

async function main(): Promise<void> {
  const args = parseRadioArgs(process.argv.slice(2));
  if (args.server) {
    await runServer();
    return;
  }
  await runDevice(args.audioDevice);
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
        const nightly = startNightlyTasteJob({
          log: musicLog,
          profile: tasteProfile,
          proposals,
          secrets,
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
      complete: houseCompleter(config, process.env, resolve("data"), undefined, undefined, musicLog, tasteProfile),
      speak: (text) => voice.speak(text),
      profile: tasteProfile,
      policy: openUnpromptedSpeech(),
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
  const cutoff = wakeCutoff(process.env);
  const wake = await startWake();
  let socket: Awaited<ReturnType<typeof connectLocalHouse>>;
  try {
    socket = await connectLocalHouse(url, process.env.RADIO_DAYS_PAIRING_KEY ?? "");
  } catch (error) {
    wake.stop();
    throw error;
  }
  process.stderr.write(`${EN.listeningForWake}\n`);
  const lamp = new Lamp();
  const capture = captureCommand(process.platform, config.audioDevice);
  const mic = spawn(capture.command, capture.args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: envForCapture(process.env),
  });
  discardStderr(mic);
  let microphoneClosed = false;
  const endMicrophone = (): void => {
    if (microphoneClosed) return;
    microphoneClosed = true;
    const closed = closeRadio(() => {
      wake.stop();
      socket.close();
    });
    process.stderr.write(`${closed.line}\n`);
    process.exitCode = closed.exitCode;
  };
  watchMicrophone(mic, endMicrophone);
  if (mic.stdout === null) {
    endMicrophone();
    return;
  }
  const replies = socketFrames(socket);
  try {
    await runDeviceLoop({
      frames: framesFrom(mic.stdout),
      replies,
      score: (pcm) => wake.score(pcm),
      suspend: () => wake.suspend(),
      cutoff,
      lamp,
      onWake: (line) => {
        process.stderr.write(`${line}\n`);
      },
      onScore: (probabilities) => {
        writeWakeDebug(process.env, probabilities, (line) => {
          process.stderr.write(`${line}\n`);
        });
      },
      play: (audio) => playPcm(config.audioDevice, audio),
      onStation: async (url) => {
        await playStationFrame(url, process.env);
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
    });
    endMicrophone();
  } catch (error) {
    if (!microphoneClosed) {
      microphoneClosed = true;
      wake.stop();
      socket.close();
    }
    throw error;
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
  const playback = playbackCommand(process.platform, device, audio.sampleRateHz);
  const child = spawn(playback.command, playback.args, {
    stdio: ["pipe", "ignore", "pipe"],
    env: envForLocalModels(process.env),
  });
  if (child.stdin === null) throw new Error(EN.audioMissing);
  const stdin = child.stdin;
  const firstByteAt = Date.now();
  const finished = whenPlayerExits(child, stdin);
  try {
    stdin.write(audio.pcm);
    stdin.end();
  } catch {
    // A dead player reports the failure through the close or error event.
  }
  await finished;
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
