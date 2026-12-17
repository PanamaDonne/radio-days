import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { WebSocketServer, WebSocket as HouseSocket } from "ws";

import { presentedKeyMatches } from "./admin/crypto.ts";
import { stationUrlAllowed } from "./admin/state.ts";
import { answerUtterance } from "./answer.ts";
import { isSilence } from "./audio.ts";
import { AsyncQueue } from "./async-queue.ts";
import type { DeviceFrame, ServerFrame } from "./device-loop.ts";
import { Lamp } from "./lamp.ts";
import { currentHouseLevel } from "./loudness.ts";
import { LISTEN_TIMEOUT_MS, MAX_UTTERANCE_BYTES, MIN_SPEECH_BYTES, SILENCE_RMS } from "./listen.ts";
import { isLocalWebSocketUrl, normalizeHost, resolvedAddressesAreLoopback } from "./local-url.ts";
import { EN } from "./messages.ts";
import {
  commitPatternAnswer,
  PATTERN_ANSWER_TIMEOUT_MS,
  preparePatternAsk,
  type PatternAskResult,
} from "./music/pattern-ask.ts";
import type { TasteProfile } from "./music/taste.ts";
import type { Reply } from "./turn.ts";
import { openUnpromptedSpeech, type UnpromptedSpeechPolicy } from "./unprompted.ts";

const CONNECT_TIMEOUT_MS = 3_000;

export function pairingKeysMatch(presented: string, expected: string): boolean {
  if (presented.length === 0 || expected.length === 0) return false;
  const left = createHash("sha256").update(presented).digest();
  const right = createHash("sha256").update(expected).digest();
  return timingSafeEqual(left, right);
}

export function isHouseAdminOrigin(origin: string): boolean {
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
  pairingKeyHash?: string | null;
  remoteAddress: string | undefined;
}): boolean {
  if (Array.isArray(input.origin) || Array.isArray(input.pairingKey)) return false;
  const presented = input.pairingKey ?? "";
  const keyOk = acceptsPresentedKey(presented, input.expectedKey, input.pairingKeyHash);
  if (!isLoopbackPeer(input.remoteAddress) && !keyOk) return false;
  if (input.origin !== undefined) return isHouseAdminOrigin(input.origin);
  return keyOk;
}

function currentPairingHash(input: {
  pairingKeyHash?: string | null;
  pairingKeyHashForConnection?: () => string | null;
}): string | null | undefined {
  if (input.pairingKeyHashForConnection !== undefined) return input.pairingKeyHashForConnection();
  return input.pairingKeyHash;
}

function acceptsPresentedKey(presented: string, expectedKey: string, pairingKeyHash: string | null | undefined): boolean {
  if (pairingKeyHash !== undefined && pairingKeyHash !== null && pairingKeyHash.length > 0) {
    return presentedKeyMatches(presented, pairingKeyHash);
  }
  return pairingKeysMatch(presented, expectedKey);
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
  if (type === "station" && "url" in parsed && typeof parsed.url === "string" && stationUrlAllowed(parsed.url)) {
    const volume = frameVolume(parsed);
    return volume === undefined ? { type: "station", url: parsed.url } : { type: "station", url: parsed.url, volume };
  }
  if (type === "stop") return { type: "stop" };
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

type PatternOffer = {
  proposal: unknown;
  settle: (result: PatternAskResult) => void;
};

type SessionItem =
  | { kind: "device"; raw: string }
  | { kind: "offer"; offer: PatternOffer }
  | { kind: "timeout"; token: object }
  | { kind: "ended" };

type LiveAnswer = {
  id: string;
  token: object;
  timer: ReturnType<typeof setTimeout>;
  considered: Extract<Awaited<ReturnType<TasteProfile["considerProposal"]>>, { decision: "ask" }>;
  offer: PatternOffer;
  chunks: Buffer[];
  bytes: number;
};

export async function acceptHouseSession(input: {
  messages: AsyncIterable<string>;
  send: (frame: ServerFrame) => void;
  transcribe: (pcm: Buffer) => Promise<string>;
  complete: (command: string, usedTokens: number) => Promise<Reply>;
  speak: (text: string) => Promise<{ pcm: Buffer; sampleRateHz: number }>;
  now?: () => number;
  usedTokens?: number;
  onLatency?: (latencyMs: number) => void;
  offers?: AsyncIterable<PatternOffer>;
  profile?: TasteProfile | null;
  policy?: UnpromptedSpeechPolicy;
  answerTimeoutMs?: number;
}): Promise<void> {
  const now = input.now ?? Date.now;
  const lamp = new Lamp();
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let usedTokens = input.usedTokens ?? 0;
  let armed = false;
  let armedAt: number | null = null;
  let stationOn = false;
  let suppressId: string | null = null;

  const reset = (): void => {
    pending = [];
    pendingBytes = 0;
    armed = false;
    armedAt = null;
    usedTokens = 0;
  };

  const finish = async (): Promise<void> => {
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
      complete: async (command, used) => {
        const reply = await input.complete(command, used);
        // The radio stream stops before the confirmation is spoken.
        if (reply.stopped === true) {
          input.send({ type: "stop" });
          stationOn = false;
        }
        return reply;
      },
      speak: input.speak,
    });
    usedTokens = answered.usedTokens;
    armed = answered.armed;
    if (!armed) armedAt = null;
    if (answered.speech !== null) {
      input.send(speechFrame(answered.speech));
      if (answered.stopped !== true && answered.stationUrl !== undefined && stationUrlAllowed(answered.stationUrl)) {
        input.send({ type: "station", url: answered.stationUrl, volume: currentHouseLevel() });
        stationOn = true;
      } else if (answered.stopped !== true && answered.startedUrl !== undefined && answered.startedUrl.trim().length > 0) {
        input.send({ type: "stop" });
        stationOn = true;
      } else if (answered.stopped !== true) {
        stationOn = false;
      }
      input.send({ type: "done", latencyMs: answered.latencyMs });
      if (answered.latencyMs !== null) input.onLatency?.(answered.latencyMs);
      return;
    }
    if (answered.armed) {
      input.send({ type: "listening" });
      return;
    }
    input.send({ type: "error", code: "failed" });
  };

  const inbox = new AsyncQueue<SessionItem>();
  const held: PatternOffer[] = [];
  let ending = false;
  let answering: LiveAnswer | null = null;
  const profile = input.profile ?? null;
  const answerTimeoutMs = input.answerTimeoutMs ?? PATTERN_ANSWER_TIMEOUT_MS;

  const canAsk = (): boolean => answering === null && !armed && pendingBytes === 0 && !stationOn && suppressId === null;

  const finishAnswer = async (transcript: string | null): Promise<void> => {
    if (answering === null || profile === null) return;
    const current = answering;
    answering = null;
    clearTimeout(current.timer);
    suppressId = current.id;
    input.send({ type: "done", latencyMs: null });
    current.offer.settle(await commitPatternAnswer(profile, current.considered, transcript));
  };

  const finishTimedOut = async (token: object): Promise<void> => {
    if (answering === null || answering.token !== token) return;
    await finishAnswer(null);
  };

  const takeAnswer = async (raw: string): Promise<void> => {
    const frame = decodeDeviceFrame(raw);
    if (frame === null || answering === null) return;
    switch (frame.type) {
      case "ready":
        return;
      case "cancel":
        await finishAnswer(null);
        return;
      case "audio": {
        if (answering === null) return;
        const chunk = pcmFrom(frame.pcmBase64);
        if (chunk === null) return;
        answering.chunks.push(chunk);
        answering.bytes += chunk.length;
        if (answering.bytes <= MAX_UTTERANCE_BYTES) return;
        break;
      }
      case "end":
        break;
      default: {
        const unreachable: never = frame;
        return unreachable;
      }
    }
    if (answering === null) return;
    const pcm = Buffer.concat(answering.chunks);
    answering.chunks = [];
    answering.bytes = 0;
    if (pcm.length < MIN_SPEECH_BYTES || isSilence(pcm, SILENCE_RMS)) {
      await finishAnswer(null);
      return;
    }
    try {
      await finishAnswer(await input.transcribe(pcm));
    } catch {
      await finishAnswer(null);
    }
  };

  const absorb = async (): Promise<boolean> => {
    // The microphone pump yields twice before a frame sits in the inbox.
    await Promise.resolve();
    await Promise.resolve();
    const queued = inbox.pullReady();
    const devices: string[] = [];
    for (const item of queued) {
      if (item.kind === "device") devices.push(item.raw);
      else if (item.kind === "offer") held.push(item.offer);
      else if (item.kind === "timeout") inbox.push(item);
      else ending = true;
    }
    if (devices.length === 0) return false;
    for (const raw of devices) {
      permit.push(true);
      await routeDevice(raw);
    }
    return true;
  };

  const beginOffer = async (offer: PatternOffer): Promise<void> => {
    let settled = false;
    const settle = (result: PatternAskResult): void => {
      if (settled) return;
      settled = true;
      offer.settle(result);
    };
    try {
      if (profile === null) {
        settle({ outcome: "unsaved", reason: "invalid" });
        return;
      }
      let prepared: Awaited<ReturnType<typeof preparePatternAsk>>;
      try {
        prepared = await preparePatternAsk({
          proposal: offer.proposal,
          profile,
          policy: input.policy ?? openUnpromptedSpeech(),
        });
      } catch {
        settle({ outcome: "unsaved", reason: "invalid" });
        return;
      }
      const spokeFirst = await absorb();
      if (ending) {
        settle({ outcome: "unsaved", reason: "silent" });
        return;
      }
      if (!prepared.ready) {
        settle(prepared.result);
        return;
      }
      if (spokeFirst || !canAsk()) {
        held.unshift(offer);
        return;
      }
      let audio: { pcm: Buffer; sampleRateHz: number };
      try {
        audio = await input.speak(prepared.question);
      } catch {
        settle({ outcome: "unsaved", reason: "silent" });
        return;
      }
      const spokeDuring = await absorb();
      if (ending) {
        settle({ outcome: "unsaved", reason: "silent" });
        return;
      }
      if (spokeDuring || !canAsk()) {
        held.unshift(offer);
        return;
      }
      const id = `pattern-${randomUUID()}`;
      input.send(speechFrame(audio));
      input.send({ type: "listening", answerId: id });
      const token = {};
      const timer = setTimeout(() => {
        inbox.push({ kind: "timeout", token });
      }, playbackDelayMs(audio) + answerTimeoutMs);
      answering = { id, token, timer, considered: prepared.considered, offer, chunks: [], bytes: 0 };
      settled = true;
    } catch {
      settle({ outcome: "unsaved", reason: "invalid" });
    }
  };

  const drain = async (): Promise<void> => {
    while (canAsk() && !ending && held.length > 0) {
      const offer = held.shift();
      if (offer === undefined) return;
      await beginOffer(offer);
    }
  };

  const handleDevice = async (raw: string): Promise<void> => {
    const frame = decodeDeviceFrame(raw);
    if (frame === null || frame.type === "ready") return;
    if (frame.type === "cancel") {
      reset();
      return;
    }
    if (frame.type === "end") {
      await finish();
      return;
    }
    if (frame.type === "audio") {
      const chunk = pcmFrom(frame.pcmBase64);
      if (chunk === null) return;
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
      if (pendingBytes > MAX_UTTERANCE_BYTES) await finish();
      return;
    }
    const unreachable: never = frame;
    return unreachable;
  };

  // Read one microphone frame at a time. The frame source can move a clock between
  // frames, and the queue cannot tell an undefined value from empty.
  const permit = new AsyncQueue<true>();
  permit.push(true);
  const messageIterator = input.messages[Symbol.asyncIterator]();
  void (async () => {
    try {
      for (;;) {
        const allowed = await permit.next();
        if (allowed.done === true) return;
        const step = await messageIterator.next();
        if (step.done === true) {
          inbox.push({ kind: "ended" });
          return;
        }
        inbox.push({ kind: "device", raw: step.value });
      }
    } catch {
      inbox.push({ kind: "ended" });
    }
  })();
  if (input.offers !== undefined) {
    const offers = input.offers;
    void (async () => {
      for await (const offer of offers) {
        if (ending) offer.settle({ outcome: "unsaved", reason: "silent" });
        else inbox.push({ kind: "offer", offer });
      }
    })();
  }

  const routeDevice = async (raw: string): Promise<void> => {
    const frame = decodeDeviceFrame(raw);
    if (frame === null) return;
    if (frame.type === "ready") {
      if (suppressId !== null && frame.answerId === suppressId) suppressId = null;
      return;
    }
    if (suppressId !== null) return;
    if (frame.answerId !== undefined) {
      if (answering !== null && frame.answerId === answering.id) await takeAnswer(raw);
      return;
    }
    if (answering !== null) return;
    await handleDevice(raw);
  };

  const stop = (): void => {
    ending = true;
    if (answering !== null) {
      clearTimeout(answering.timer);
      const current = answering;
      answering = null;
      current.offer.settle({ outcome: "unsaved", reason: "silent" });
    }
    suppressId = null;
    for (const offer of held) offer.settle({ outcome: "unsaved", reason: "silent" });
    held.length = 0;
    for (const queued of inbox.pullReady()) {
      if (queued.kind === "offer") queued.offer.settle({ outcome: "unsaved", reason: "silent" });
    }
  };

  for (;;) {
    const next = await inbox.next();
    if (next.done === true) return;
    const item = next.value;
    if (item.kind === "ended") {
      stop();
      return;
    }
    if (item.kind === "timeout") {
      await finishTimedOut(item.token);
      await drain();
      if (ending) {
        stop();
        return;
      }
      continue;
    }
    if (item.kind === "offer") {
      if (!canAsk()) held.push(item.offer);
      else await beginOffer(item.offer);
      await drain();
      if (ending) {
        stop();
        return;
      }
      continue;
    }
    if (item.kind === "device") {
      await routeDevice(item.raw);
      permit.push(true);
      await drain();
      if (ending) {
        stop();
        return;
      }
      continue;
    }
    const unreachable: never = item;
    return unreachable;
  }
}

export async function startHouseServer(input: {
  host: string;
  port: number;
  pairingKey: string;
  pairingKeyHash?: string | null;
  pairingKeyHashForConnection?: () => string | null;
  transcribe: (pcm: Buffer) => Promise<string>;
  complete: (command: string, usedTokens: number) => Promise<Reply>;
  speak: (text: string) => Promise<{ pcm: Buffer; sampleRateHz: number }>;
  profile?: TasteProfile | null;
  policy?: UnpromptedSpeechPolicy;
}): Promise<{ url: string; close: () => Promise<void>; offerPattern: (proposal: unknown) => Promise<PatternAskResult> }> {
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
        pairingKeyHash: currentPairingHash(input),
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

  const sessions: { offers: AsyncQueue<PatternOffer>; open: boolean; radio: boolean }[] = [];

  server.on("connection", (socket, request: IncomingMessage) => {
    if (
      !admitHouseClient({
        origin: request.headers.origin,
        pairingKey: request.headers["x-radio-days-key"],
        expectedKey: input.pairingKey,
        pairingKeyHash: currentPairingHash(input),
        remoteAddress: request.socket.remoteAddress,
      })
    ) {
      socket.close();
      return;
    }
    const incoming = new AsyncQueue<string>();
    const offers = new AsyncQueue<PatternOffer>();
    const presented = request.headers["x-radio-days-key"];
    const radio = typeof presented === "string" && acceptsPresentedKey(presented, input.pairingKey, currentPairingHash(input));
    const session = { offers, open: true, radio };
    sessions.push(session);
    const closeSession = (): void => {
      session.open = false;
      const index = sessions.indexOf(session);
      if (index >= 0) sessions.splice(index, 1);
      incoming.close();
      offers.close();
    };
    socket.on("message", (data: unknown) => {
      const text = typeof data === "string" ? data : Buffer.isBuffer(data) ? data.toString("utf8") : null;
      if (text !== null) incoming.push(text);
    });
    socket.on("close", closeSession);
    socket.on("error", closeSession);
    void acceptHouseSession({
      messages: incoming,
      offers,
      profile: input.profile ?? null,
      policy: input.policy ?? openUnpromptedSpeech(),
      send: (frame) => {
        if (socket.readyState === HouseSocket.OPEN) socket.send(JSON.stringify(frame));
      },
      transcribe: input.transcribe,
      complete: input.complete,
      speak: input.speak,
    }).catch(() => {
      if (socket.readyState === HouseSocket.OPEN) socket.send(JSON.stringify({ type: "error", code: "failed" }));
    });
  });

  return {
    url,
    offerPattern: (proposal) => {
      const session = latestRadio(sessions);
      if (session === undefined) return Promise.resolve({ outcome: "unsaved", reason: "silent" });
      if (input.profile == null) return Promise.resolve({ outcome: "unsaved", reason: "invalid" });
      return new Promise((resolve) => {
        if (!session.open) {
          resolve({ outcome: "unsaved", reason: "silent" });
          return;
        }
        const queued = session.offers.push({ proposal, settle: resolve });
        if (!queued) resolve({ outcome: "unsaved", reason: "silent" });
      });
    },
    close: () =>
      new Promise((resolveClose, reject) => {
        server.close((error) => {
          if (error instanceof Error) reject(new Error(EN.failed));
          else resolveClose();
        });
      }),
  };
}

function latestRadio(
  sessions: readonly { offers: AsyncQueue<PatternOffer>; open: boolean; radio: boolean }[],
): { offers: AsyncQueue<PatternOffer>; open: boolean; radio: boolean } | undefined {
  for (let index = sessions.length - 1; index >= 0; index -= 1) {
    const session = sessions[index];
    if (session !== undefined && session.open && session.radio) return session;
  }
  return undefined;
}

function playbackDelayMs(audio: { pcm: Buffer; sampleRateHz: number }): number {
  if (!Number.isFinite(audio.sampleRateHz) || audio.sampleRateHz <= 0) return 0;
  return Math.ceil((audio.pcm.length / (audio.sampleRateHz * 2)) * 1000);
}

function readAnswerId(record: object): string | undefined | null {
  if (!("answerId" in record)) return undefined;
  const value = (record as { answerId?: unknown }).answerId;
  if (typeof value !== "string" || !/^pattern-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)) return null;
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
