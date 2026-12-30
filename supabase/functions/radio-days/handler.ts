export const STT_TIMEOUT_MS = 15_000;
export const WEBHOOK_POST_TIMEOUT_MS = 15_000;
export const TTS_TIMEOUT_MS = 15_000;
export const CALLBACK_WAIT_MS = 120_000;
export const AUDIO_BODY_LIMIT = 512 * 1024;
export const CALLBACK_BODY_LIMIT = 65_536;
export const STT_MODEL_ID = "scribe_v3";
export const TTS_MODEL_ID = "eleven_v4_turbo";
export const TTS_VOICE_ID = "JBFqnCBsd6RMkjVDRZzb";
export const STT_URL = "https://api.elevenlabs.io/v1/speech-to-text";
export const TTS_URL = `https://api.elevenlabs.io/v1/text-to-speech/${TTS_VOICE_ID}?output_format=pcm_16000`;

export const ERRORS = {
  notConfigured: "Radio Days is not configured.",
  speechFailed: "The question could not be heard.",
  webhookFailed: "The question could not be sent.",
  webhookTimeout: "The reply did not arrive in time.",
  speakFailed: "The reply could not be spoken.",
  failed: "The conversation could not be finished.",
  badRequest: "The request could not be read.",
} as const;

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export type EnvReader = (name: string) => string | undefined;

export type ReplyStatus = "waiting" | "ready" | "failed" | "expired";

export type ReplyRecord = {
  requestId: string;
  status: ReplyStatus;
  language: "en" | "sv";
  error: string | null;
  audio: Uint8Array | null;
  createdAt: number;
};

export type ReplyStore = {
  create(record: ReplyRecord): Promise<void>;
  get(requestId: string): Promise<ReplyRecord | null>;
  update(requestId: string, patch: Partial<ReplyRecord>): Promise<boolean>;
};

export type HandlerDeps = {
  env: EnvReader;
  fetchImpl: FetchLike;
  store: ReplyStore;
  now?: () => number;
  createId?: () => string;
};

type Secrets = {
  elevenLabsKey: string;
  webhookUrl: string;
  webhookSecret: string;
  callbackUrl: string;
  callbackSecret: string;
};

export function createMemoryStore(): ReplyStore {
  const rows = new Map<string, ReplyRecord>();
  return {
    async create(record) {
      rows.set(record.requestId, cloneRecord(record));
    },
    async get(requestId) {
      const row = rows.get(requestId);
      return row === undefined ? null : cloneRecord(row);
    },
    async update(requestId, patch) {
      const row = rows.get(requestId);
      if (row === undefined) return false;
      rows.set(requestId, cloneRecord({ ...row, ...patch, requestId }));
      return true;
    },
  };
}

export function createSupabaseStore(input: {
  url: string;
  serviceKey: string;
  fetchImpl: FetchLike;
}): ReplyStore {
  const base = `${input.url.replace(/\/$/, "")}/rest/v1/radio_replies`;
  const headers = {
    apikey: input.serviceKey,
    authorization: `Bearer ${input.serviceKey}`,
    "content-type": "application/json",
  };
  return {
    async create(record) {
      const response = await input.fetchImpl(base, {
        method: "POST",
        headers: { ...headers, prefer: "return=minimal" },
        body: JSON.stringify(toRow(record)),
        redirect: "manual",
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error("store");
      }
      await response.body?.cancel().catch(() => undefined);
    },
    async get(requestId) {
      const response = await input.fetchImpl(
        `${base}?request_id=eq.${encodeURIComponent(requestId)}&select=*`,
        { method: "GET", headers, redirect: "manual" },
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error("store");
      }
      const payload: unknown = await response.json();
      if (!Array.isArray(payload) || payload.length === 0) return null;
      return fromRow(payload[0]);
    },
    async update(requestId, patch) {
      const current = await this.get(requestId);
      if (current === null) return false;
      const next = { ...current, ...patch, requestId };
      const response = await input.fetchImpl(`${base}?request_id=eq.${encodeURIComponent(requestId)}`, {
        method: "PATCH",
        headers: { ...headers, prefer: "return=minimal" },
        body: JSON.stringify(toRow(next)),
        redirect: "manual",
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error("store");
      }
      await response.body?.cancel().catch(() => undefined);
      return true;
    },
  };
}

export async function handleRadioRequest(request: Request, deps: HandlerDeps): Promise<Response> {
  try {
    const path = routePath(new URL(request.url).pathname);
    if (path === "callback") return await handleCallback(request, deps);
    if (path === "audio") return await handleAudioFetch(request, deps);
    if (path === "ask") return await handleAsk(request, deps);
    return jsonError(404, ERRORS.failed);
  } catch {
    return jsonError(500, ERRORS.failed);
  }
}

// PAN-414 fills this in. Until pairing lands, the radio can reach the function.
export function authorizeDevice(request: Request): boolean {
  void request;
  return true;
}

async function handleAsk(request: Request, deps: HandlerDeps): Promise<Response> {
  if (request.method !== "POST") return jsonError(405, ERRORS.badRequest);
  if (!authorizeDevice(request)) return jsonError(401, ERRORS.failed);
  const secrets = readSecrets(deps.env);
  if (secrets === null) return jsonError(503, ERRORS.notConfigured);

  const contentType = request.headers.get("content-type") ?? "";
  let audio: Uint8Array;
  try {
    audio = await readBytes(request, AUDIO_BODY_LIMIT);
  } catch (error) {
    const tooLarge = error instanceof Error && error.message === "too-large";
    return jsonError(tooLarge ? 413 : 400, ERRORS.badRequest);
  }
  if (audio.byteLength === 0) return jsonError(400, ERRORS.badRequest);

  const transcript = await transcribe({
    audio,
    contentType,
    apiKey: secrets.elevenLabsKey,
    fetchImpl: deps.fetchImpl,
  });
  if (!transcript.ok) return jsonError(transcript.status, transcript.error);

  const requestId = (deps.createId ?? (() => crypto.randomUUID()))();
  const createdAt = (deps.now ?? Date.now)();
  await deps.store.create({
    requestId,
    status: "waiting",
    language: transcript.language,
    error: null,
    audio: null,
    createdAt,
  });

  const posted = await postWebhook({
    secrets,
    transcript: transcript.text,
    requestId,
    fetchImpl: deps.fetchImpl,
  });
  if (!posted.ok) {
    await deps.store.update(requestId, { status: "failed", error: posted.error });
    return jsonError(posted.status, posted.error);
  }
  return jsonOk(202, { request_id: requestId, status: "pending" });
}

async function handleCallback(request: Request, deps: HandlerDeps): Promise<Response> {
  if (request.method !== "POST") return jsonError(405, ERRORS.badRequest);
  const secrets = readSecrets(deps.env);
  if (secrets === null) return jsonError(503, ERRORS.notConfigured);
  if (!(await secretsMatch(presentedSecret(request), secrets.callbackSecret))) {
    return jsonError(401, ERRORS.failed);
  }

  let raw: string;
  try {
    raw = new TextDecoder().decode(await readBytes(request, CALLBACK_BODY_LIMIT));
  } catch (error) {
    const tooLarge = error instanceof Error && error.message === "too-large";
    return jsonError(tooLarge ? 413 : 400, ERRORS.badRequest);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw) as unknown;
  } catch {
    return jsonError(400, ERRORS.badRequest);
  }
  const reply = readCallbackReply(payload);
  if (reply === null) return jsonError(400, ERRORS.badRequest);

  const row = await deps.store.get(reply.requestId);
  if (row === null) return jsonError(404, ERRORS.failed);
  const now = (deps.now ?? Date.now)();
  if (row.status === "waiting" && now - row.createdAt > CALLBACK_WAIT_MS) {
    await deps.store.update(row.requestId, { status: "expired", error: ERRORS.webhookTimeout });
    return jsonError(410, ERRORS.failed);
  }
  if (row.status !== "waiting") {
    return jsonError(row.status === "ready" ? 409 : 410, ERRORS.failed);
  }

  const spoken = spokenPlainText(reply.text);
  if (spoken.length === 0) {
    await deps.store.update(row.requestId, { status: "failed", error: ERRORS.failed });
    return jsonError(400, ERRORS.badRequest);
  }

  const audio = await speak({
    text: spoken,
    language: row.language,
    apiKey: secrets.elevenLabsKey,
    fetchImpl: deps.fetchImpl,
  });
  if (!audio.ok) {
    await deps.store.update(row.requestId, { status: "failed", error: audio.error, audio: null });
    return jsonError(audio.status, audio.error);
  }
  await deps.store.update(row.requestId, { status: "ready", error: null, audio: audio.bytes });
  return jsonOk(200, { ok: true });
}

async function handleAudioFetch(request: Request, deps: HandlerDeps): Promise<Response> {
  if (request.method !== "GET") return jsonError(405, ERRORS.badRequest);
  if (!authorizeDevice(request)) return jsonError(401, ERRORS.failed);
  const secrets = readSecrets(deps.env);
  if (secrets === null) return jsonError(503, ERRORS.notConfigured);

  const requestId = new URL(request.url).searchParams.get("request_id")?.trim() ?? "";
  if (requestId.length === 0 || requestId.length > 80) return jsonError(400, ERRORS.badRequest);

  const row = await deps.store.get(requestId);
  if (row === null) return jsonError(404, ERRORS.failed);
  const now = (deps.now ?? Date.now)();
  if (row.status === "waiting" && now - row.createdAt > CALLBACK_WAIT_MS) {
    await deps.store.update(row.requestId, { status: "expired", error: ERRORS.webhookTimeout });
    return jsonError(504, ERRORS.webhookTimeout);
  }
  switch (row.status) {
    case "waiting":
      return jsonOk(202, { request_id: requestId, status: "pending" });
    case "ready":
      if (row.audio === null || row.audio.byteLength === 0) return jsonError(502, ERRORS.speakFailed);
      return new Response(toArrayBuffer(row.audio), {
        status: 200,
        headers: { "content-type": "audio/L16; rate=16000; channels=1" },
      });
    case "failed":
      return jsonError(502, row.error ?? ERRORS.failed);
    case "expired":
      return jsonError(504, ERRORS.webhookTimeout);
    default: {
      const unreachable: never = row.status;
      return unreachable;
    }
  }
}

async function transcribe(input: {
  audio: Uint8Array;
  contentType: string;
  apiKey: string;
  fetchImpl: FetchLike;
}): Promise<{ ok: true; text: string; language: "en" | "sv" } | { ok: false; status: number; error: string }> {
  const pcm = isPcm(input.contentType);
  const form = new FormData();
  form.set("model_id", STT_MODEL_ID);
  form.set("file_format", pcm ? "pcm_s16le_16" : "other");
  form.set("tag_audio_events", "false");
  form.set("timestamps_granularity", "none");
  const bytes = new ArrayBuffer(input.audio.byteLength);
  new Uint8Array(bytes).set(input.audio);
  form.set("file", new Blob([bytes], { type: pcm ? "audio/pcm" : input.contentType || "application/octet-stream" }), pcm ? "audio.pcm" : "audio");

  let response: Response;
  try {
    response = await input.fetchImpl(STT_URL, {
      method: "POST",
      headers: { "xi-api-key": input.apiKey },
      body: form,
      redirect: "manual",
      signal: AbortSignal.timeout(STT_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 504, error: ERRORS.speechFailed };
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, status: 502, error: ERRORS.speechFailed };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, status: 502, error: ERRORS.speechFailed };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, status: 502, error: ERRORS.speechFailed };
  }
  const text = readTranscript(payload);
  if (text === null || !/\p{L}/u.test(text)) return { ok: false, status: 502, error: ERRORS.speechFailed };
  return { ok: true, text, language: detectLanguage(payload) };
}

async function postWebhook(input: {
  secrets: Secrets;
  transcript: string;
  requestId: string;
  fetchImpl: FetchLike;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  let response: Response;
  try {
    response = await input.fetchImpl(input.secrets.webhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${input.secrets.webhookSecret}`,
      },
      body: JSON.stringify({
        transcript: input.transcript,
        request_id: input.requestId,
        callback_url: input.secrets.callbackUrl,
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(WEBHOOK_POST_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 504, error: ERRORS.webhookFailed };
  }
  if (!response.ok || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, status: 502, error: ERRORS.webhookFailed };
  }
  await response.body?.cancel().catch(() => undefined);
  return { ok: true };
}

async function speak(input: {
  text: string;
  language: "en" | "sv";
  apiKey: string;
  fetchImpl: FetchLike;
}): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; status: number; error: string }> {
  let response: Response;
  try {
    response = await input.fetchImpl(TTS_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "xi-api-key": input.apiKey,
      },
      body: JSON.stringify({
        text: input.text,
        model_id: TTS_MODEL_ID,
        language_code: input.language,
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 504, error: ERRORS.speakFailed };
  }
  if (!response.ok || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, status: 502, error: ERRORS.speakFailed };
  }
  const buffer = new Uint8Array(await response.arrayBuffer());
  if (buffer.byteLength === 0) return { ok: false, status: 502, error: ERRORS.speakFailed };
  return { ok: true, bytes: buffer };
}

function readSecrets(env: EnvReader): Secrets | null {
  const elevenLabsKey = configured(env, "ELEVENLABS_API_KEY");
  const webhookUrl = configured(env, "RADIO_DAYS_WEBHOOK_URL");
  const webhookSecret = configured(env, "RADIO_DAYS_WEBHOOK_SECRET");
  const callbackUrl = configured(env, "RADIO_DAYS_CALLBACK_URL");
  const callbackSecret = configured(env, "RADIO_DAYS_CALLBACK_SECRET");
  if (
    elevenLabsKey === undefined ||
    webhookUrl === undefined ||
    webhookSecret === undefined ||
    callbackUrl === undefined ||
    callbackSecret === undefined
  ) {
    return null;
  }
  if (!isHttpsUrl(webhookUrl) || !isHttpsUrl(callbackUrl)) return null;
  return { elevenLabsKey, webhookUrl, webhookSecret, callbackUrl, callbackSecret };
}

function configured(env: EnvReader, name: string): string | undefined {
  const value = env(name);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function isHttpsUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  return url.hostname.length > 0;
}

function routePath(pathname: string): "ask" | "callback" | "audio" | "other" {
  const trimmed = pathname.replace(/\/+$/, "") || "/";
  if (trimmed.endsWith("/callback")) return "callback";
  if (trimmed.endsWith("/audio")) return "audio";
  if (trimmed.endsWith("/radio-days") || trimmed === "/" || trimmed.endsWith("/ask")) return "ask";
  return "other";
}

function isPcm(contentType: string): boolean {
  const value = contentType.toLowerCase();
  return value.includes("audio/pcm") || value.includes("audio/l16") || value.includes("application/octet-stream") || value.length === 0;
}

function readTranscript(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("text" in payload) || typeof payload.text !== "string") return null;
  const text = payload.text.trim();
  return text.length === 0 ? null : text;
}

function detectLanguage(payload: unknown): "en" | "sv" {
  if (typeof payload !== "object" || payload === null) return "en";
  const code = "language_code" in payload && typeof payload.language_code === "string" ? payload.language_code.toLowerCase() : "";
  const probability =
    "language_probability" in payload && typeof payload.language_probability === "number" ? payload.language_probability : 1;
  if ((code === "sv" || code === "swe") && probability >= 0.5) return "sv";
  return "en";
}

function readCallbackReply(payload: unknown): { requestId: string; text: string } | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("request_id" in payload) || typeof payload.request_id !== "string") return null;
  const requestId = payload.request_id.trim();
  if (requestId.length === 0 || requestId.length > 80) return null;
  const text =
    "text" in payload && typeof payload.text === "string"
      ? payload.text
      : "reply" in payload && typeof payload.reply === "string"
        ? payload.reply
        : null;
  if (text === null) return null;
  return { requestId, text };
}

function spokenPlainText(text: string): string {
  let spoken = text.replace(/\r/g, "");
  spoken = spoken.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  spoken = spoken.replace(/https?:\/\/\S+/gi, "");
  spoken = spoken.replace(/[*_`#]+/g, "");
  spoken = spoken.replace(/^\s*[-+]\s+/gm, "");
  spoken = spoken.replace(/^\s*\d+\.\s+/gm, "");
  spoken = spoken.replace(/[<>]/g, "");
  return spoken.replace(/\s+/g, " ").trim();
}

function presentedSecret(request: Request): string {
  const authorization = request.headers.get("authorization")?.trim() ?? "";
  if (authorization.toLowerCase().startsWith("bearer ")) return authorization.slice("bearer ".length).trim();
  return request.headers.get("x-radio-days-callback-secret")?.trim() ?? "";
}

async function secretsMatch(presented: string, expected: string): Promise<boolean> {
  if (presented.length === 0 || expected.length === 0) return false;
  const encoder = new TextEncoder();
  const left = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(presented)));
  const right = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(expected)));
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) diff |= left[index]! ^ right[index]!;
  return diff === 0;
}

async function readBytes(request: Request, limit: number): Promise<Uint8Array> {
  const buffer = new Uint8Array(await request.arrayBuffer());
  if (buffer.byteLength > limit) throw new Error("too-large");
  return buffer;
}

function jsonOk(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function cloneRecord(record: ReplyRecord): ReplyRecord {
  return {
    ...record,
    audio: record.audio === null ? null : new Uint8Array(record.audio),
  };
}

function toRow(record: ReplyRecord): Record<string, unknown> {
  return {
    request_id: record.requestId,
    status: record.status,
    language: record.language,
    error: record.error,
    audio_base64: record.audio === null ? null : bytesToBase64(record.audio),
    created_at_ms: record.createdAt,
  };
}

function fromRow(value: unknown): ReplyRecord | null {
  if (typeof value !== "object" || value === null) return null;
  if (!("request_id" in value) || typeof value.request_id !== "string") return null;
  if (!("status" in value) || !isStatus(value.status)) return null;
  const language = "language" in value && value.language === "sv" ? "sv" : "en";
  const error = "error" in value && typeof value.error === "string" ? value.error : null;
  const createdAt = "created_at_ms" in value && typeof value.created_at_ms === "number" ? value.created_at_ms : 0;
  const audio =
    "audio_base64" in value && typeof value.audio_base64 === "string" ? base64ToBytes(value.audio_base64) : null;
  return {
    requestId: value.request_id,
    status: value.status,
    language,
    error,
    audio,
    createdAt,
  };
}

function isStatus(value: unknown): value is ReplyStatus {
  return value === "waiting" || value === "ready" || value === "failed" || value === "expired";
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const value of bytes) binary += String.fromCharCode(value);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
