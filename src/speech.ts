import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import {
  hostNeedsResolution,
  isLocalModelBaseUrl,
  normalizeHost,
  resolvedAddressesAreLocal,
  resolvedAddressesAreLoopback,
} from "./local-url.ts";
import { EN } from "./messages.ts";
import type { SpeechHop } from "./privacy-gate.ts";
import { scrubError } from "./secrets.ts";

export const PIPER_ENGLISH_VOICE = "en_US-lessac-medium";
export const PIPER_SWEDISH_VOICE = "sv_SE-nst-medium";
export const KOKORO_ENGLISH_VOICE = "af_heart";
export const KOKORO_SAMPLE_RATE_HZ = 24_000;
export const SPEECH_TIMEOUT_MS = 15_000;

const KOKORO_VOICE = /^[ab][fm]_[a-z0-9]{1,32}$/;

export type SpeechEngine = "piper" | "kokoro";

export type SpeechSelection = {
  engine: SpeechEngine;
  voice: string;
  hop: SpeechHop;
};

export type SpeechAudio = {
  pcm: Buffer;
  sampleRateHz: number;
};

type LookupHost = (hostname: string) => Promise<readonly string[]>;

export function resolveSpeech(
  env: NodeJS.ProcessEnv,
): { ok: true; selection: SpeechSelection } | { ok: false; text: string } {
  const engine = namedEngine((env.RADIO_DAYS_TTS ?? "").trim().toLowerCase());
  if (engine === null) return { ok: false, text: EN.speechRemote };

  const requested = (env.RADIO_DAYS_TTS_VOICE ?? "").trim();
  const voice = requested.length === 0 ? defaultVoice(engine) : requested;
  if (!voiceAllowed(engine, voice)) return { ok: false, text: EN.voiceMissing };

  const baseUrl = (env.RADIO_DAYS_TTS_BASE_URL ?? "").trim();
  if (baseUrl.length > 0 && !isLocalModelBaseUrl(baseUrl)) return { ok: false, text: EN.speechRemote };

  switch (engine) {
    case "piper":
      return { ok: true, selection: { engine, voice, hop: { kind: "local-worker" } } };
    case "kokoro":
      if (baseUrl.length === 0) return { ok: false, text: EN.speechMissing };
      return { ok: true, selection: { engine, voice, hop: { kind: "http", url: baseUrl } } };
    default: {
      const unreachable: never = engine;
      return unreachable;
    }
  }
}

export function speechForTurn(
  env: NodeJS.ProcessEnv,
  override?: SpeechHop,
): { ok: true; hop: SpeechHop } | { ok: false; text: string } {
  if (override !== undefined) return { ok: true, hop: override };
  const resolved = resolveSpeech(env);
  if (!resolved.ok) return resolved;
  return { ok: true, hop: resolved.selection.hop };
}

export async function speakKokoro(input: {
  selection: SpeechSelection;
  text: string;
  apiKey: string;
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
  lookupHost?: LookupHost;
}): Promise<{ ok: true; audio: SpeechAudio } | { ok: false; text: string }> {
  if (input.selection.engine !== "kokoro" || input.selection.hop.kind !== "http") {
    return { ok: false, text: EN.speechRemote };
  }
  const pinned = await pinSpeechUrl(input.selection.hop.url, input.lookupHost ?? defaultLookup);
  if (pinned === null) return { ok: false, text: EN.speechRemote };

  const apiKey = input.apiKey.trim();
  if (apiKey.length > 0 && pinned.endpoint.protocol !== "https:" && !resolvedAddressesAreLoopback(pinned.addresses)) {
    return { ok: false, text: EN.keyOnLan };
  }

  const secrets = [input.apiKey, apiKey, input.text];
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (apiKey.length > 0) headers.authorization = `Bearer ${apiKey}`;

  let response: Response;
  try {
    response = await input.fetchImpl(pinned.endpoint.toString(), {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "kokoro",
        input: input.text,
        voice: input.selection.voice,
        response_format: "pcm",
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
    });
  } catch (error) {
    throw scrubError(error, secrets, EN.failed);
  }

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, text: EN.speechRemote };
  }
  if (response.url !== "" && !isLocalModelBaseUrl(response.url)) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, text: EN.speechRemote };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    const statusLine = `Provider kokoro returned HTTP ${response.status}`;
    throw scrubError(new Error(statusLine), secrets, statusLine);
  }

  let bytes: ArrayBuffer;
  try {
    bytes = await response.arrayBuffer();
  } catch (error) {
    throw scrubError(error, secrets, EN.failed);
  }
  const pcm = Buffer.from(bytes);
  if (pcm.length === 0 || pcm.length % 2 !== 0) throw new Error(EN.failed);
  return { ok: true, audio: { pcm, sampleRateHz: KOKORO_SAMPLE_RATE_HZ } };
}

function namedEngine(value: string): SpeechEngine | null {
  if (value.length === 0 || value === "piper") return "piper";
  if (value === "kokoro") return "kokoro";
  return null;
}

function defaultVoice(engine: SpeechEngine): string {
  switch (engine) {
    case "piper":
      return PIPER_ENGLISH_VOICE;
    case "kokoro":
      return KOKORO_ENGLISH_VOICE;
    default: {
      const unreachable: never = engine;
      return unreachable;
    }
  }
}

function voiceAllowed(engine: SpeechEngine, voice: string): boolean {
  switch (engine) {
    case "piper":
      return voice === PIPER_ENGLISH_VOICE || voice === PIPER_SWEDISH_VOICE;
    case "kokoro":
      return KOKORO_VOICE.test(voice);
    default: {
      const unreachable: never = engine;
      return unreachable;
    }
  }
}

async function defaultLookup(hostname: string): Promise<readonly string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

async function pinSpeechUrl(
  baseUrl: string,
  lookupHost: LookupHost,
): Promise<{ endpoint: URL; addresses: readonly string[] } | null> {
  let endpoint: URL;
  try {
    endpoint = new URL(baseUrl.trim());
  } catch {
    return null;
  }
  if (!isLocalModelBaseUrl(endpoint.toString())) return null;

  let addresses: readonly string[];
  if (hostNeedsResolution(endpoint.hostname)) {
    try {
      addresses = await lookupHost(endpoint.hostname);
    } catch {
      return null;
    }
    if (!resolvedAddressesAreLocal(addresses)) return null;
    const pinned = addresses[0];
    if (pinned === undefined) return null;
    endpoint.hostname = isIP(pinned) === 6 ? `[${pinned}]` : pinned;
  } else {
    addresses = [normalizeHost(endpoint.hostname)];
    if (!resolvedAddressesAreLocal(addresses)) return null;
  }

  const path = endpoint.pathname.replace(/\/$/, "");
  endpoint.pathname = `${path}/audio/speech`;
  endpoint.search = "";
  endpoint.hash = "";
  endpoint.username = "";
  endpoint.password = "";
  return { endpoint, addresses };
}
