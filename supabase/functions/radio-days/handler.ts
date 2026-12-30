export const STT_TIMEOUT_MS = 15_000;
export const WEBHOOK_POST_TIMEOUT_MS = 15_000;
export const TTS_TIMEOUT_MS = 15_000;
export const DB_TIMEOUT_MS = 15_000;
export const CALLBACK_WAIT_MS = 120_000;
export const AUDIO_BODY_LIMIT = 512 * 1024;
export const CALLBACK_BODY_LIMIT = 65_536;
export const TTS_AUDIO_LIMIT = 2 * 1024 * 1024;
export const PCM_MAX_BYTES = 16_000 * 2 * 15;
export const MAX_SPOKEN_CHARS = 400;
export const PER_RADIO_ASK_LIMIT = 5;
export const GLOBAL_ASK_LIMIT = 8;
export const ASK_WINDOW_MS = 60_000;
export const STT_MODEL_ID = "scribe_v3";
export const TTS_MODEL_ID = "eleven_v4_turbo";
export const TTS_VOICE_ID = "JBFqnCBsd6RMkjVDRZzb";
export const STT_URL = "https://api.elevenlabs.io/v1/speech-to-text";
export const TTS_URL = `https://api.elevenlabs.io/v1/text-to-speech/${TTS_VOICE_ID}?output_format=pcm_16000`;
export const PCM_CONTENT_TYPE = "audio/pcm; rate=16000; encoding=s16le; channels=1";

export const ERRORS = {
  notConfigured: "Radio Days is not configured.",
  speechFailed: "The question could not be heard.",
  webhookFailed: "The question could not be sent.",
  webhookTimeout: "The reply did not arrive in time.",
  speakFailed: "The reply could not be spoken.",
  failed: "The conversation could not be finished.",
  badRequest: "The request could not be read.",
  unauthorized: "The radio is not paired.",
  rateLimited: "The radio asked too many questions.",
} as const;

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export type EnvReader = (name: string) => string | undefined;

export type ReplyStatus = "waiting" | "speaking" | "ready" | "failed" | "expired";

export type ReplyRecord = {
  requestId: string;
  deviceId: string;
  status: ReplyStatus;
  language: "en" | "sv";
  error: string | null;
  audio: Uint8Array | null;
  createdAt: number;
};

export type ReplyStore = {
  create(record: ReplyRecord): Promise<void>;
  get(requestId: string): Promise<ReplyRecord | null>;
  updateIf(requestId: string, from: ReplyStatus, patch: Partial<ReplyRecord>): Promise<boolean>;
  purge(now: number): Promise<void>;
};

export type DeviceDirectory = {
  lookupHash(tokenHash: string): Promise<{ deviceId: string } | null>;
};

export type RateLimiter = {
  take(deviceId: string, now: number): Promise<boolean>;
};

export type HandlerDeps = {
  env: EnvReader;
  fetchImpl: FetchLike;
  store: ReplyStore;
  devices: DeviceDirectory;
  rateLimit: RateLimiter;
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
    async updateIf(requestId, from, patch) {
      const row = rows.get(requestId);
      if (row === undefined || row.status !== from) return false;
      rows.set(requestId, cloneRecord({ ...row, ...patch, requestId, status: patch.status ?? row.status }));
      return true;
    },
    async purge(now) {
      for (const [requestId, row] of rows) {
        if (now - row.createdAt <= CALLBACK_WAIT_MS) continue;
        if (row.audio !== null) rows.set(requestId, cloneRecord({ ...row, audio: null }));
      }
    },
  };
}

export function createMemoryDevices(
  entries: { deviceId: string; token: string; revoked?: boolean }[],
): DeviceDirectory {
  return {
    async lookupHash(tokenHash) {
      for (const entry of entries) {
        if (entry.revoked === true) continue;
        if ((await hashToken(entry.token)) === tokenHash) return { deviceId: entry.deviceId };
      }
      return null;
    },
  };
}

export function createMemoryRateLimit(
  radioLimit = PER_RADIO_ASK_LIMIT,
  globalLimit = GLOBAL_ASK_LIMIT,
  windowMs = ASK_WINDOW_MS,
): RateLimiter {
  const events: { deviceId: string; at: number }[] = [];
  let chain = Promise.resolve();
  return {
    take(deviceId, now) {
      const run = chain.then(() => {
        for (let index = events.length - 1; index >= 0; index -= 1) {
          if (now - events[index]!.at >= windowMs) events.splice(index, 1);
        }
        const radioCount = events.filter((event) => event.deviceId === deviceId).length;
        if (radioCount >= radioLimit || events.length >= globalLimit) return false;
        events.push({ deviceId, at: now });
        return true;
      });
      chain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}

export function createSupabaseStore(input: {
  url: string;
  serviceKey: string;
  fetchImpl: FetchLike;
}): ReplyStore {
  const base = `${input.url.replace(/\/$/, "")}/rest/v1/radio_replies`;
  const headers = restHeaders(input.serviceKey);
  return {
    async create(record) {
      const response = await input.fetchImpl(base, {
        method: "POST",
        headers: { ...headers, prefer: "return=minimal" },
        body: JSON.stringify(toRow(record)),
        redirect: "manual",
      });
      await discard(response, response.ok);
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
    async updateIf(requestId, from, patch) {
      const current = await this.get(requestId);
      if (current === null || current.status !== from) return false;
      const next = { ...current, ...patch, requestId, status: patch.status ?? current.status };
      const response = await input.fetchImpl(
        `${base}?request_id=eq.${encodeURIComponent(requestId)}&status=eq.${encodeURIComponent(from)}`,
        {
          method: "PATCH",
          headers: { ...headers, prefer: "return=representation" },
          body: JSON.stringify(toRow(next)),
          redirect: "manual",
        },
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error("store");
      }
      const payload: unknown = await response.json();
      return Array.isArray(payload) && payload.length > 0;
    },
    async purge(now) {
      const cutoff = now - CALLBACK_WAIT_MS;
      const response = await input.fetchImpl(`${base}?created_at_ms=lt.${cutoff}&audio_base64=not.is.null`, {
        method: "PATCH",
        headers: { ...headers, prefer: "return=minimal" },
        body: JSON.stringify({ audio_base64: null }),
        redirect: "manual",
      });
      await discard(response, response.ok);
    },
  };
}

export function createSupabaseDevices(input: {
  url: string;
  serviceKey: string;
  fetchImpl: FetchLike;
}): DeviceDirectory {
  const base = `${input.url.replace(/\/$/, "")}/rest/v1/radio_devices`;
  const headers = restHeaders(input.serviceKey);
  return {
    async lookupHash(tokenHash) {
      const response = await input.fetchImpl(
        `${base}?token_hash=eq.${encodeURIComponent(tokenHash)}&revoked=eq.false&select=device_id`,
        { method: "GET", headers, redirect: "manual" },
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error("store");
      }
      const payload: unknown = await response.json();
      if (!Array.isArray(payload) || payload.length === 0) return null;
      const row = payload[0];
      if (typeof row !== "object" || row === null || !("device_id" in row) || typeof row.device_id !== "string") {
        return null;
      }
      return { deviceId: row.device_id };
    },
  };
}

export function createSupabaseRateLimit(input: {
  url: string;
  serviceKey: string;
  fetchImpl: FetchLike;
}): RateLimiter {
  const url = `${input.url.replace(/\/$/, "")}/rest/v1/rpc/take_radio_ask`;
  const headers = restHeaders(input.serviceKey);
  return {
    async take(deviceId, now) {
      const response = await input.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          p_device_id: deviceId,
          p_now: now,
          p_window_ms: ASK_WINDOW_MS,
          p_radio_limit: PER_RADIO_ASK_LIMIT,
          p_global_limit: GLOBAL_ASK_LIMIT,
        }),
        redirect: "manual",
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error("store");
      }
      const payload: unknown = await response.json();
      return payload === true;
    },
  };
}

export function readStoreConfig(env: EnvReader): { url: string; serviceKey: string } | null {
  const url = configured(env, "SUPABASE_URL");
  if (url === undefined || !isHttpsUrl(url)) return null;
  const serviceKey = readServiceKey(env);
  if (serviceKey === undefined) return null;
  return { url, serviceKey };
}

export function timedFetch(fetchImpl: FetchLike, timeoutMs = DB_TIMEOUT_MS): FetchLike {
  return (url, init) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal === undefined || init.signal === null ? timeout : AbortSignal.any([timeout, init.signal]);
    return fetchImpl(url, { ...init, signal });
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

export async function authorizeDevice(
  request: Request,
  devices: DeviceDirectory,
): Promise<{ deviceId: string } | null> {
  const token = presentedBearer(request);
  if (token.length === 0) return null;
  return devices.lookupHash(await hashToken(token));
}

async function handleAsk(request: Request, deps: HandlerDeps): Promise<Response> {
  if (request.method !== "POST") return jsonError(405, ERRORS.badRequest);
  const device = await authorizeDevice(request, deps.devices);
  if (device === null) return jsonError(401, ERRORS.unauthorized);
  const secrets = readSecrets(deps.env);
  if (secrets === null) return jsonError(503, ERRORS.notConfigured);

  const contentType = request.headers.get("content-type") ?? "";
  const audioKind = audioKindOf(contentType);
  if (audioKind === null) return jsonError(415, ERRORS.badRequest);

  let audio: Uint8Array;
  try {
    audio = await readBytes(request, AUDIO_BODY_LIMIT);
  } catch (error) {
    const tooLarge = error instanceof Error && error.message === "too-large";
    return jsonError(tooLarge ? 413 : 400, ERRORS.badRequest);
  }
  if (audio.byteLength === 0) return jsonError(400, ERRORS.badRequest);
  if (audioKind === "pcm" && audio.byteLength > PCM_MAX_BYTES) return jsonError(413, ERRORS.badRequest);

  const now = (deps.now ?? Date.now)();
  if (!(await deps.rateLimit.take(device.deviceId, now))) return jsonError(429, ERRORS.rateLimited);
  await deps.store.purge(now);

  const transcript = await transcribe({
    audio,
    contentType,
    pcm: audioKind === "pcm",
    apiKey: secrets.elevenLabsKey,
    fetchImpl: deps.fetchImpl,
  });
  if (!transcript.ok) return jsonError(transcript.status, transcript.error);

  const requestId = (deps.createId ?? (() => crypto.randomUUID()))();
  await deps.store.create({
    requestId,
    deviceId: device.deviceId,
    status: "waiting",
    language: transcript.language,
    error: null,
    audio: null,
    createdAt: now,
  });

  const posted = await postWebhook({
    secrets,
    transcript: transcript.text,
    requestId,
    fetchImpl: deps.fetchImpl,
  });
  if (!posted.ok) {
    await deps.store.updateIf(requestId, "waiting", { status: "failed", error: posted.error });
    const current = await deps.store.get(requestId);
    if (current?.status === "ready" || current?.status === "speaking") {
      return jsonOk(202, { request_id: requestId, status: "pending" });
    }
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
    await deps.store.updateIf(row.requestId, "waiting", { status: "expired", error: ERRORS.webhookTimeout });
    return jsonError(410, ERRORS.failed);
  }
  if (row.status !== "waiting") {
    return jsonError(row.status === "ready" || row.status === "speaking" ? 409 : 410, ERRORS.failed);
  }

  const spoken = spokenPlainText(reply.text);
  if (spoken.length === 0 || spoken.length > MAX_SPOKEN_CHARS) {
    await deps.store.updateIf(row.requestId, "waiting", { status: "failed", error: ERRORS.speakFailed });
    return jsonError(400, ERRORS.speakFailed);
  }

  const claimed = await deps.store.updateIf(row.requestId, "waiting", { status: "speaking" });
  if (!claimed) {
    const current = await deps.store.get(row.requestId);
    return jsonError(current?.status === "ready" || current?.status === "speaking" ? 409 : 410, ERRORS.failed);
  }

  const audio = await speak({
    text: spoken,
    language: row.language,
    apiKey: secrets.elevenLabsKey,
    fetchImpl: deps.fetchImpl,
  });
  if (!audio.ok) {
    await deps.store.updateIf(row.requestId, "speaking", { status: "failed", error: audio.error, audio: null });
    return jsonError(audio.status, audio.error);
  }
  const finished = await deps.store.updateIf(row.requestId, "speaking", {
    status: "ready",
    error: null,
    audio: audio.bytes,
  });
  if (!finished) return jsonError(410, ERRORS.failed);
  return jsonOk(200, { ok: true });
}

async function handleAudioFetch(request: Request, deps: HandlerDeps): Promise<Response> {
  if (request.method !== "GET") return jsonError(405, ERRORS.badRequest);
  const device = await authorizeDevice(request, deps.devices);
  if (device === null) return jsonError(401, ERRORS.unauthorized);
  const secrets = readSecrets(deps.env);
  if (secrets === null) return jsonError(503, ERRORS.notConfigured);

  const requestId = new URL(request.url).searchParams.get("request_id")?.trim() ?? "";
  if (requestId.length === 0 || requestId.length > 80) return jsonError(400, ERRORS.badRequest);

  const now = (deps.now ?? Date.now)();
  await deps.store.purge(now);
  let row = await deps.store.get(requestId);
  if (row === null || row.deviceId !== device.deviceId) return jsonError(404, ERRORS.failed);
  if ((row.status === "waiting" || row.status === "speaking") && now - row.createdAt > CALLBACK_WAIT_MS) {
    const expired = await deps.store.updateIf(row.requestId, row.status, {
      status: "expired",
      error: ERRORS.webhookTimeout,
      audio: null,
    });
    if (expired) return jsonError(504, ERRORS.webhookTimeout);
    row = await deps.store.get(requestId);
    if (row === null || row.deviceId !== device.deviceId) return jsonError(404, ERRORS.failed);
  }
  switch (row.status) {
    case "waiting":
    case "speaking":
      return jsonOk(202, { request_id: requestId, status: "pending" });
    case "ready":
      if (row.audio === null || row.audio.byteLength === 0) return jsonError(502, ERRORS.speakFailed);
      return new Response(toArrayBuffer(row.audio), {
        status: 200,
        headers: {
          "content-type": PCM_CONTENT_TYPE,
          "cache-control": "no-store",
        },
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
  pcm: boolean;
  apiKey: string;
  fetchImpl: FetchLike;
}): Promise<{ ok: true; text: string; language: "en" | "sv" } | { ok: false; status: number; error: string }> {
  const form = new FormData();
  form.set("model_id", STT_MODEL_ID);
  form.set("file_format", input.pcm ? "pcm_s16le_16" : "other");
  form.set("tag_audio_events", "false");
  form.set("timestamps_granularity", "none");
  const bytes = new ArrayBuffer(input.audio.byteLength);
  new Uint8Array(bytes).set(input.audio);
  form.set(
    "file",
    new Blob([bytes], { type: input.pcm ? "audio/pcm" : "audio/wav" }),
    input.pcm ? "audio.pcm" : "audio.wav",
  );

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
  try {
    const buffer = await readBytes(response, TTS_AUDIO_LIMIT);
    if (buffer.byteLength === 0) return { ok: false, status: 502, error: ERRORS.speakFailed };
    return { ok: true, bytes: buffer };
  } catch {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, status: 502, error: ERRORS.speakFailed };
  }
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

function readServiceKey(env: EnvReader): string | undefined {
  const legacy = configured(env, "SUPABASE_SERVICE_ROLE_KEY");
  if (legacy !== undefined) return legacy;
  const raw = configured(env, "SUPABASE_SECRET_KEYS");
  if (raw === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || !("default" in parsed)) return undefined;
    return typeof parsed.default === "string" && parsed.default.trim().length > 0 ? parsed.default.trim() : undefined;
  } catch {
    return undefined;
  }
}

function configured(env: EnvReader, name: string): string | undefined {
  const value = env(name);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

export function isHttpsUrl(value: string): boolean {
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

function audioKindOf(contentType: string): "pcm" | "wav" | null {
  const value = contentType.toLowerCase();
  if (value.includes("audio/pcm") || value.includes("audio/l16")) return "pcm";
  if (value.includes("audio/wav") || value.includes("audio/wave") || value.includes("audio/x-wav")) return "wav";
  return null;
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

function presentedBearer(request: Request): string {
  const authorization = request.headers.get("authorization")?.trim() ?? "";
  if (authorization.toLowerCase().startsWith("bearer ")) return authorization.slice("bearer ".length).trim();
  return "";
}

function presentedSecret(request: Request): string {
  const bearer = presentedBearer(request);
  if (bearer.length > 0) return bearer;
  return request.headers.get("x-radio-days-callback-secret")?.trim() ?? "";
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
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

async function readBytes(request: Request | Response, limit: number): Promise<Uint8Array> {
  if (request.body === null) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new Error("too-large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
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
    device_id: record.deviceId,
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
  if (!("device_id" in value) || typeof value.device_id !== "string") return null;
  if (!("status" in value) || !isStatus(value.status)) return null;
  const language = "language" in value && value.language === "sv" ? "sv" : "en";
  const error = "error" in value && typeof value.error === "string" ? value.error : null;
  const createdAt = "created_at_ms" in value && typeof value.created_at_ms === "number" ? value.created_at_ms : 0;
  const audio =
    "audio_base64" in value && typeof value.audio_base64 === "string" ? base64ToBytes(value.audio_base64) : null;
  return {
    requestId: value.request_id,
    deviceId: value.device_id,
    status: value.status,
    language,
    error,
    audio,
    createdAt,
  };
}

function isStatus(value: unknown): value is ReplyStatus {
  return value === "waiting" || value === "speaking" || value === "ready" || value === "failed" || value === "expired";
}

function restHeaders(serviceKey: string): Record<string, string> {
  return {
    apikey: serviceKey,
    authorization: `Bearer ${serviceKey}`,
    "content-type": "application/json",
  };
}

async function discard(response: Response, ok: boolean): Promise<void> {
  if (!ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("store");
  }
  await response.body?.cancel().catch(() => undefined);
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
