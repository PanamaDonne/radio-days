import type { ChildProcess } from "node:child_process";
import type { EventEmitter } from "node:events";
import type { Writable } from "node:stream";

import { EN } from "./messages.ts";

export function ignoreStreamError(stream: EventEmitter): void {
  stream.on("error", () => undefined);
}

export function watchMicrophone(mic: EventEmitter, onEnd: () => void): void {
  mic.on("error", onEnd);
}

export function whenPlayerExits(player: ChildProcess, stdin: Writable): Promise<void> {
  ignoreStreamError(stdin);
  return new Promise((resolveDone, reject) => {
    let settled = false;
    const fail = (): void => {
      if (settled) return;
      settled = true;
      reject(new Error(EN.audioMissing));
    };
    player.on("error", fail);
    stdin.on("error", fail);
    player.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (code === 0) resolveDone();
      else reject(new Error(EN.audioMissing));
    });
  });
}

export function captureArgs(device: string): string[] {
  assertDevice(device);
  return ["-D", device, "-f", "S16_LE", "-r", "16000", "-c", "1", "-t", "raw", "-q"];
}

export function playbackArgs(device: string, sampleRate: number): string[] {
  assertDevice(device);
  return ["-D", device, "-f", "S16_LE", "-r", String(sampleRate), "-c", "1", "-t", "raw", "-q"];
}

export type AudioCommand = { command: string; args: string[] };

const RAW_OUTPUT = ["-t", "raw", "-r", "16000", "-c", "1", "-b", "16", "-e", "signed-integer", "-L", "-"];

export function captureCommand(platform: NodeJS.Platform, device: string): AudioCommand {
  assertDevice(device);
  if (platform === "darwin") {
    // The format belongs to the output file. CoreAudio keeps the microphone's
    // own rate, and SoX resamples that to 16 kHz mono little-endian.
    return { command: "sox", args: ["-q", "-t", "coreaudio", device, ...RAW_OUTPUT] };
  }
  return { command: "arecord", args: captureArgs(device) };
}

export function playbackCommand(platform: NodeJS.Platform, device: string, sampleRate: number): AudioCommand {
  assertDevice(device);
  if (platform === "darwin") {
    const raw = ["-q", "-t", "raw", "-r", String(sampleRate), "-e", "signed-integer", "-b", "16", "-c", "1", "-L", "-"];
    if (device === "default") return { command: "play", args: raw };
    return { command: "sox", args: [...raw, "-t", "coreaudio", device] };
  }
  return { command: "aplay", args: playbackArgs(device, sampleRate) };
}

export function playbackFileCommand(platform: NodeJS.Platform, device: string, sampleRate: number, file: string): AudioCommand {
  assertDevice(device);
  assertDevice(file);
  if (platform === "darwin") {
    const raw = ["-q", "-t", "raw", "-r", String(sampleRate), "-e", "signed-integer", "-b", "16", "-c", "1", "-L", file];
    if (device === "default") return { command: "play", args: raw };
    return { command: "sox", args: [...raw, "-t", "coreaudio", device] };
  }
  return { command: "aplay", args: [...playbackArgs(device, sampleRate), file] };
}

export function whenProcessExits(player: ChildProcess): Promise<void> {
  return new Promise((resolveDone, reject) => {
    let settled = false;
    const fail = (): void => {
      if (settled) return;
      settled = true;
      reject(new Error(EN.audioMissing));
    };
    player.on("error", fail);
    player.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (code === 0) resolveDone();
      else reject(new Error(EN.audioMissing));
    });
  });
}

export function rms(pcm: Buffer): number {
  const samples = Math.floor(pcm.length / 2);
  if (samples === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples; index += 1) {
    const sample = pcm.readInt16LE(index * 2);
    sum += sample * sample;
  }
  return Math.sqrt(sum / samples);
}

export function isSilence(pcm: Buffer, threshold: number): boolean {
  return rms(pcm) < threshold;
}

function assertDevice(device: string): void {
  if (device.length === 0 || device.includes("\0") || /[\r\n]/.test(device)) {
    throw new Error(EN.invalidDevice);
  }
}
