import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { WebSocketServer, WebSocket as HouseSocket } from "ws";

import { answerUtterance } from "./answer.ts";
import { isSilence } from "./audio.ts";
import { AsyncQueue } from "./async-queue.ts";
import type { DeviceFrame, ServerFrame } from "./device-loop.ts";
import { Lamp } from "./lamp.ts";
import { currentHouseLevel } from "./loudness.ts";
import { LISTEN_TIMEOUT_MS, MAX_UTTERANCE_BYTES, MIN_SPEECH_BYTES, SILENCE_RMS } from "./listen.ts";
import { isLocalWebSocketUrl, normalizeHost, resolvedAddressesAreLoopback } from "./local-url.ts";
import { EN } from "./messages.ts";
import type { Reply } from "./turn.ts";

const CONNECT_TIMEOUT_MS = 3_000;

export function pairingKeysMatch(presented: string, expected: string): boolean {
  if (presented.length === 0 || expected.length === 0) return false;
  const left = createHash("sha256").update(presented).digest();
  const right = createHash("sha256").update(expected).digest();
  return timingSafeEqual(left, right);
}

export function isHouseLocalOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  const host = normalizeHost(url.hostname);
  if (host === "localhost") return true;
  return resolvedAddressesAreLoopback([host]);
}

function isLoopbackPeer(address: string | undefined): boolean {
  if (address === undefined) return false;
  const host = normalizeHost(address);
  const mapped = host.startsWith("::ffff:") ? host.slice("::ffff:".length) : host;
  return resolvedAddressesAreLoopback([mapped]);
}

export function admitHouseClient(input: {
  origin: string | string[] | undefined;
  pairingKey: string | string[] | undefined;
  expectedKey: string;
  remoteAddress: string | undefined;
}): boolean {
  if (Array.isArray(input.origin) || Array.isArray(input.pairingKey)) return false;
  const presented = input.pairingKey ?? "";
  const keyOk = pairingKeysMatch(presented, input.expectedKey);
  if (!isLoopbackPeer(input.remoteAddress) && !keyOk) return false;
  if (input.origin !== undefined) return isHouseLocalOrigin(input.origin);
  return keyOk;
}

export function decodeDeviceFrame(raw: string): DeviceFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || !("type" in parsed)) return null;
  const answerId = readAnswerId(parsed);
  if (answerId === null) return null;
  const type = parsed.type;
  if (type === "ready") return answerId === undefined ? null : { type, answerId };
  if (type === "end" || type === "cancel") return answerId === undefined ? { type } : { type, answerId };
  if (type === "audio" && "pcmBase64" in parsed && typeof parsed.pcmBase64 === "string") {
    return answerId === undefined ? { type, pcmBase64: parsed.pcmBase64 } : { type, pcmBase64: parsed.pcmBase64, answerId };
  }
  return null;
}

export function decodeServerFrame(raw: string): ServerFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || !("type" in parsed)) return null;
  const type = parsed.type;
  if (type === "listening") {
    const answerId = readAnswerId(parsed);
    if (answerId === null) return null;
    return answerId === undefined ? { type: "listening" } : { type: "listening", answerId };
  }
  if (type === "error" && "code" in parsed && parsed.code === "failed") return { type: "error", code: "failed" };
  if (type === "done" && "latencyMs" in parsed) {
    const latencyMs = parsed.latencyMs;
    if (latencyMs === null || typeof latencyMs === "number") return { type: "done", latencyMs };
  }
  if (
    type === "speech" &&
    "pcmBase64" in parsed &&
    typeof parsed.pcmBase64 === "string" &&
    "sampleRateHz" in parsed &&
    typeof parsed.sampleRateHz === "number"
  ) {
    const volume = frameVolume(parsed);
    return volume === undefined
      ? { type: "speech", pcmBase64: parsed.pcmBase64, sampleRateHz: parsed.sampleRateHz }
      : { type: "speech", pcmBase64: parsed.pcmBase64, sampleRateHz: parsed.sampleRateHz, volume };
  }
  return null;
}

export function houseListeningLine(url: string): string {
  if (!isLocalWebSocketUrl(url)) throw new Error(EN.serverRemote);
  return `House server listening on ${url}`;
}

function frameVolume(parsed: object): number | undefined {
  if (!("volume" in parsed) || typeof parsed.volume !== "number") return undefined;
  if (!Number.isInteger(parsed.volume) || parsed.volume < 0 || parsed.volume > 100) return undefined;
  return parsed.volume;
}

function speechFrame(audio: { pcm: Buffer; sampleRateHz: number }): ServerFrame {
  return {
    type: "speech",
    pcmBase64: audio.pcm.toString("base64"),
    sampleRateHz: audio.sampleRateHz,
    volume: currentHouseLevel(),
  };
}

function pcmFrom(base64: string): Buffer | null {
  if (base64.length === 0 || base64.length > 2_000_000) return null;
  const buffer = Buffer.from(base64, "base64");
  return buffer.length === 0 ? null : buffer;
}

export async function acceptHouseSession(input: {
  messages: AsyncIterable<string>;
  send: (frame: ServerFrame) => void;
  transcribe: (pcm: Buffer) => Promise<string>;
  complete: (command: string, usedTokens: number, signal?: AbortSignal) => Promise<Reply>;
  speak: (text: string) => Promise<{ pcm: Buffer; sampleRateHz: number }>;
  now?: () => number;
  usedTokens?: number;
  onLatency?: (latencyMs: number, path: "local" | "bot" | null) => void;
  pauseMusic?: () => Promise<void>;
}): Promise<void> {
  const now = input.now ?? Date.now;
  const lamp = new Lamp();
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let usedTokens = input.usedTokens ?? 0;
  let armed = false;
  let armedAt: number | null = null;
  let generation = 0;
  let abort: AbortController | null = null;
  let inflight: Promise<void> = Promise.resolve();

  const reset = (): void => {
    pending = [];
    pendingBytes = 0;
    armed = false;
    armedAt = null;
    usedTokens = 0;
  };

  const stopTurn = (): void => {
    generation += 1;
    abort?.abort();
    abort = null;
  };

  const finish = async (turn: number, signal: AbortSignal): Promise<void> => {
    const pcm = Buffer.concat(pending);
    pending = [];
    pendingBytes = 0;
    if (!armed) return;
    if (pcm.length < MIN_SPEECH_BYTES || isSilence(pcm, SILENCE_RMS)) {
      input.send({ type: "listening" });
      return;
    }
    const speechEndedAt = now();
    const answered = await answerUtterance({
      pcm,
      usedTokens,
      speechEndedAt,
      lamp,
      now,
      transcribe: input.transcribe,
      complete: input.complete,
      speak: input.speak,
      signal,
    });
    if (turn !== generation || signal.aborted) return;
    usedTokens = answered.usedTokens;
    armed = answered.armed;
    if (!armed) armedAt = null;
    if (answered.speech !== null) {
      input.send(speechFrame(answered.speech));
      input.send({ type: "done", latencyMs: answered.latencyMs });
      if (answered.latencyMs !== null) input.onLatency?.(answered.latencyMs, answered.path);
      return;
    }
    if (answered.armed) {
      input.send({ type: "listening" });
      return;
    }
    input.send({ type: "error", code: "failed" });
  };

  const startTurn = (): void => {
    stopTurn();
    const turn = generation;
    abort = new AbortController();
    const signal = abort.signal;
    inflight = finish(turn, signal).catch(() => {
      if (turn === generation && !signal.aborted) input.send({ type: "error", code: "failed" });
    });
  };

  const handleDevice = async (raw: string): Promise<void> => {
    const frame = decodeDeviceFrame(raw);
    if (frame === null || frame.type === "ready") return;
    if (frame.type === "cancel") {
      reset();
      return;
    }
    if (frame.type === "end") {
      startTurn();
      await inflight;
      return;
    }
    if (frame.type === "audio") {
      const chunk = pcmFrom(frame.pcmBase64);
      if (chunk === null) return;
      const started = !armed;
      if (!armed) {
        armed = true;
        armedAt = now();
      }
      if (armedAt !== null && now() - armedAt >= LISTEN_TIMEOUT_MS) {
        reset();
        return;
      }
      pending.push(chunk);
      pendingBytes += chunk.length;
      if (started) {
        void input.pauseMusic?.().catch(() => undefined);
      }
      if (pendingBytes > MAX_UTTERANCE_BYTES) {
        startTurn();
        await inflight;
      }
      return;
    }
    const unreachable: never = frame;
    return unreachable;
  };

  const handoff = new MessageHandoff();
  const reading = (async (): Promise<void> => {
    try {
      for await (const raw of input.messages) {
        if (decodeDeviceFrame(raw)?.type === "cancel") stopTurn();
        await handoff.put(raw);
      }
    } finally {
      handoff.close();
    }
  })();

  for (;;) {
    const raw = await handoff.take();
    if (raw === null) break;
    await handleDevice(raw);
  }
  await reading;
  await inflight;
}

class MessageHandoff {
  #value: string | null = null;
  #closed = false;
  #putWait: (() => void) | null = null;
  #takeWait: (() => void) | null = null;

  async put(value: string): Promise<void> {
    while (this.#value !== null && !this.#closed) {
      await new Promise<void>((resolveWait) => {
        this.#putWait = resolveWait;
      });
    }
    if (this.#closed) return;
    this.#value = value;
    const takeWait = this.#takeWait;
    this.#takeWait = null;
    takeWait?.();
    while (this.#value !== null && !this.#closed) {
      await new Promise<void>((resolveWait) => {
        this.#putWait = resolveWait;
      });
    }
  }

  async take(): Promise<string | null> {
    while (this.#value === null && !this.#closed) {
      await new Promise<void>((resolveWait) => {
        this.#takeWait = resolveWait;
      });
    }
    const value = this.#value;
    this.#value = null;
    const putWait = this.#putWait;
    this.#putWait = null;
    putWait?.();
    return value;
  }

  close(): void {
    this.#closed = true;
    const takeWait = this.#takeWait;
    const putWait = this.#putWait;
    this.#takeWait = null;
    this.#putWait = null;
    takeWait?.();
    putWait?.();
  }
}

export async function startHouseServer(input: {
  host: string;
  port: number;
  pairingKey: string;
  transcribe: (pcm: Buffer) => Promise<string>;
  complete: (command: string, usedTokens: number, signal?: AbortSignal) => Promise<Reply>;
  speak: (text: string) => Promise<{ pcm: Buffer; sampleRateHz: number }>;
  onLatency?: (latencyMs: number, path: "local" | "bot" | null) => void;
  pauseMusic?: () => Promise<void>;
}): Promise<{ url: string; close: () => Promise<void> }> {
  const urlHost = input.host.includes(":") && !input.host.startsWith("[") ? `[${input.host}]` : input.host;
  const probe = `ws://${urlHost}:${input.port === 0 ? 1 : input.port}`;
  if (!isLocalWebSocketUrl(probe)) throw new Error(EN.serverRemote);

  const server = new WebSocketServer({
    host: input.host,
    port: input.port,
    maxPayload: 2_000_000,
    verifyClient: (info: { req: IncomingMessage }) =>
      admitHouseClient({
        origin: info.req.headers.origin,
        pairingKey: info.req.headers["x-radio-days-key"],
        expectedKey: input.pairingKey,
        remoteAddress: info.req.socket.remoteAddress,
      }),
  });
  await new Promise<void>((resolveReady, reject) => {
    server.once("listening", () => resolveReady());
    server.once("error", () => reject(new Error(EN.serverUnreachable)));
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error(EN.failed);
  const url = `ws://${urlHost}:${address.port}`;

  server.on("connection", (socket, request: IncomingMessage) => {
    if (
      !admitHouseClient({
        origin: request.headers.origin,
        pairingKey: request.headers["x-radio-days-key"],
        expectedKey: input.pairingKey,
        remoteAddress: request.socket.remoteAddress,
      })
    ) {
      socket.close();
      return;
    }
    const incoming = new AsyncQueue<string>();
    const closeSession = (): void => {
      incoming.close();
    };
    socket.on("message", (data: unknown) => {
      const text = typeof data === "string" ? data : Buffer.isBuffer(data) ? data.toString("utf8") : null;
      if (text !== null) incoming.push(text);
    });
    socket.on("close", closeSession);
    socket.on("error", closeSession);
    void acceptHouseSession({
      messages: incoming,
      send: (frame) => {
        if (socket.readyState === HouseSocket.OPEN) socket.send(JSON.stringify(frame));
      },
      transcribe: input.transcribe,
      complete: input.complete,
      speak: input.speak,
      onLatency: input.onLatency,
      pauseMusic: input.pauseMusic,
    }).catch(() => {
      if (socket.readyState === HouseSocket.OPEN) socket.send(JSON.stringify({ type: "error", code: "failed" }));
    });
  });

  return {
    url,
    close: () =>
      new Promise((resolveClose, reject) => {
        server.close((error) => {
          if (error instanceof Error) reject(new Error(EN.failed));
          else resolveClose();
        });
      }),
  };
}

function readAnswerId(record: object): string | undefined | null {
  if (!("answerId" in record)) return undefined;
  const value = (record as { answerId?: unknown }).answerId;
  if (typeof value !== "string" || value.length === 0 || value.length > 80) return null;
  return value;
}

export function connectLocalHouse(url: string, pairingKey = ""): Promise<HouseSocket> {
  if (!isLocalWebSocketUrl(url)) return Promise.reject(new Error(EN.serverRemote));
  return new Promise((resolveSocket, reject) => {
    const headers = pairingKey.length > 0 ? { "x-radio-days-key": pairingKey } : undefined;
    const socket = new HouseSocket(url, { headers });
    let settled = false;
    const fail = (): void => {
      if (settled) return;
      settled = true;
      socket.close();
      reject(new Error(EN.serverUnreachable));
    };
    const timer = setTimeout(fail, CONNECT_TIMEOUT_MS);
    socket.addEventListener("open", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveSocket(socket);
    });
    socket.addEventListener("error", fail);
  });
}
