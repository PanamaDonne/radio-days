import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  AUDIO_BODY_LIMIT,
  CALLBACK_WAIT_MS,
  ERRORS,
  GLOBAL_ASK_LIMIT,
  MAX_SPOKEN_CHARS,
  PCM_CONTENT_TYPE,
  PER_RADIO_ASK_LIMIT,
  STT_MODEL_ID,
  STT_URL,
  TTS_MODEL_ID,
  TTS_URL,
  createMemoryDevices,
  createMemoryRateLimit,
  createMemoryStore,
  createSupabaseRateLimit,
  createSupabaseStore,
  handleRadioRequest,
  readStoreConfig,
  type FetchLike,
  type HandlerDeps,
  type ReplyStore,
} from "../supabase/functions/radio-days/handler.ts";

const ELEVEN_KEY = "eleven-secret-key";
const WEBHOOK_SECRET = "webhook-secret";
const CALLBACK_SECRET = "callback-secret";
const WEBHOOK_URL = "https://webhook.example/hook";
const CALLBACK_URL = "https://radio.example/functions/v1/radio-days/callback";
const TOKEN_A = "device-token-a";
const TOKEN_B = "device-token-b";
const TOKEN_REVOKED = "device-token-revoked";

function envMap(overrides: Record<string, string | undefined> = {}): HandlerDeps["env"] {
  const values: Record<string, string | undefined> = {
    ELEVENLABS_API_KEY: ELEVEN_KEY,
    RADIO_DAYS_WEBHOOK_URL: WEBHOOK_URL,
    RADIO_DAYS_WEBHOOK_SECRET: WEBHOOK_SECRET,
    RADIO_DAYS_CALLBACK_URL: CALLBACK_URL,
    RADIO_DAYS_CALLBACK_SECRET: CALLBACK_SECRET,
    ...overrides,
  };
  return (name) => values[name];
}

function pcm(): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new ArrayBuffer(320));
}

function devices() {
  return createMemoryDevices([
    { deviceId: "radio-a", token: TOKEN_A },
    { deviceId: "radio-b", token: TOKEN_B },
    { deviceId: "radio-revoked", token: TOKEN_REVOKED, revoked: true },
  ]);
}

function deps(overrides: Partial<HandlerDeps> & { fetchImpl: FetchLike; store?: ReplyStore }): HandlerDeps {
  return {
    env: envMap(),
    store: overrides.store ?? createMemoryStore(),
    devices: devices(),
    rateLimit: createMemoryRateLimit(),
    createId: () => "req-1",
    now: () => 1_000,
    ...overrides,
  };
}

async function ask(
  handlerDeps: HandlerDeps,
  body: Uint8Array<ArrayBuffer> = pcm(),
  token: string | null = TOKEN_A,
  contentType = "audio/pcm",
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": contentType };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return handleRadioRequest(
    new Request("https://radio.example/functions/v1/radio-days", {
      method: "POST",
      headers,
      body: new Blob([body]),
    }),
    handlerDeps,
  );
}

async function callback(
  handlerDeps: HandlerDeps,
  payload: unknown,
  secret: string | null = CALLBACK_SECRET,
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (secret !== null) headers.authorization = `Bearer ${secret}`;
  return handleRadioRequest(
    new Request("https://radio.example/functions/v1/radio-days/callback", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    }),
    handlerDeps,
  );
}

async function fetchAudio(
  handlerDeps: HandlerDeps,
  requestId = "req-1",
  token: string | null = TOKEN_A,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return handleRadioRequest(
    new Request(`https://radio.example/functions/v1/radio-days/audio?request_id=${requestId}`, { headers }),
    handlerDeps,
  );
}

function mockReplyRest(): { fetchImpl: FetchLike } {
  const rows = new Map<string, Record<string, unknown>>();
  return {
    fetchImpl: async (url, init) => {
      const method = init?.method ?? "GET";
      if (method === "POST") {
        const row = JSON.parse(String(init?.body)) as Record<string, unknown>;
        rows.set(String(row.request_id), row);
        return new Response(null, { status: 201 });
      }
      if (method === "GET") {
        const id = new URL(url).searchParams.get("request_id")?.replace("eq.", "") ?? "";
        const row = rows.get(id);
        const snapshot = row === undefined ? [] : [{ ...row }];
        await new Promise((resolve) => setTimeout(resolve, 30));
        return jsonResponse(snapshot);
      }
      const parsed = new URL(url);
      const id = parsed.searchParams.get("request_id")?.replace("eq.", "") ?? "";
      const from = parsed.searchParams.get("status")?.replace("eq.", "") ?? "";
      const current = rows.get(id);
      if (current === undefined || (from.length > 0 && current.status !== from)) return jsonResponse([]);
      const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
      rows.set(id, { ...current, ...patch });
      return jsonResponse([rows.get(id)]);
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function cloudFetch(spoken: { text?: unknown } = {}): FetchLike {
  return async (url, init) => {
    if (url === STT_URL) return jsonResponse({ text: "What time is it?", language_code: "en", language_probability: 0.99 });
    if (url === WEBHOOK_URL) return new Response(null, { status: 202 });
    if (url === TTS_URL) {
      spoken.text = JSON.parse(String(init?.body)) as unknown;
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    }
    throw new Error(`unexpected ${url}`);
  };
}

test("radio audio becomes a transcript that is posted to the Radio Days webhook", async () => {
  const calls: { url: string; key: string | null; authorization: string | null; model: string | null; body: unknown }[] =
    [];
  const handlerDeps = deps({
    fetchImpl: async (url, init) => {
      const headers = new Headers(init?.headers);
      if (url === STT_URL) {
        const form = init?.body;
        assert.ok(form instanceof FormData);
        calls.push({
          url,
          key: headers.get("xi-api-key"),
          authorization: headers.get("authorization"),
          model: String(form.get("model_id")),
          body: null,
        });
        return jsonResponse({ text: "What time is it?", language_code: "en", language_probability: 0.99 });
      }
      calls.push({
        url,
        key: headers.get("xi-api-key"),
        authorization: headers.get("authorization"),
        model: null,
        body: JSON.parse(String(init?.body)) as unknown,
      });
      return new Response(null, { status: 202 });
    },
  });

  const response = await ask(handlerDeps);
  const payload = (await response.json()) as { request_id: string; status: string };
  assert.equal(response.status, 202);
  assert.deepEqual(payload, { request_id: "req-1", status: "pending" });
  assert.equal(calls[0]?.url, STT_URL);
  assert.equal(calls[0]?.key, ELEVEN_KEY);
  assert.equal(calls[0]?.model, STT_MODEL_ID);
  assert.equal(calls[1]?.url, WEBHOOK_URL);
  assert.equal(calls[1]?.authorization, `Bearer ${WEBHOOK_SECRET}`);
  assert.deepEqual(calls[1]?.body, {
    transcript: "What time is it?",
    request_id: "req-1",
    callback_url: CALLBACK_URL,
  });
  assert.equal(JSON.stringify(payload).includes(ELEVEN_KEY), false);
  assert.equal(JSON.stringify(payload).includes(WEBHOOK_SECRET), false);
});

test("the bot reply is spoken with ElevenLabs v4 Turbo and can be fetched by the radio", async () => {
  const spoken: { text?: unknown } = {};
  const handlerDeps = deps({ fetchImpl: cloudFetch(spoken) });

  assert.equal((await ask(handlerDeps)).status, 202);
  const pending = await fetchAudio(handlerDeps);
  assert.equal(pending.status, 202);

  const accepted = await callback(handlerDeps, {
    request_id: "req-1",
    text: "**It is three.** See https://example.com",
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(spoken.text, {
    text: "It is three. See",
    model_id: TTS_MODEL_ID,
    language_code: "en",
  });

  const audio = await fetchAudio(handlerDeps);
  assert.equal(audio.status, 200);
  assert.equal(audio.headers.get("content-type"), PCM_CONTENT_TYPE);
  assert.equal(audio.headers.get("cache-control"), "no-store");
  assert.deepEqual(new Uint8Array(await audio.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));
});

test("Swedish speech is transcribed and the reply is spoken in Swedish", async () => {
  let spoken: unknown = null;
  const handlerDeps = deps({
    fetchImpl: async (url, init) => {
      if (url === STT_URL) {
        return jsonResponse({ text: "Vad är klockan?", language_code: "swe", language_probability: 0.91 });
      }
      if (url === WEBHOOK_URL) return new Response(null, { status: 202 });
      spoken = JSON.parse(String(init?.body)) as unknown;
      return new Response(new Uint8Array([9, 9]), { status: 200 });
    },
  });
  assert.equal((await ask(handlerDeps)).status, 202);
  assert.equal((await callback(handlerDeps, { request_id: "req-1", text: "Klockan är tre." })).status, 200);
  assert.deepEqual(spoken, {
    text: "Klockan är tre.",
    model_id: TTS_MODEL_ID,
    language_code: "sv",
  });
});

test("the function does not answer the question itself", async () => {
  let webhookTranscript = "";
  const handlerDeps = deps({
    fetchImpl: async (url, init) => {
      if (url === STT_URL) return jsonResponse({ text: "What time is it?", language_code: "en" });
      if (url === WEBHOOK_URL) {
        webhookTranscript = (JSON.parse(String(init?.body)) as { transcript: string }).transcript;
        return new Response(null, { status: 202 });
      }
      const body = JSON.parse(String(init?.body)) as { text: string };
      assert.equal(body.text, "It is three.");
      return new Response(new Uint8Array([1]), { status: 200 });
    },
  });
  await ask(handlerDeps);
  await callback(handlerDeps, { request_id: "req-1", reply: "It is three." });
  assert.equal(webhookTranscript, "What time is it?");
});

test("speech-to-text failure kinds do not call the webhook", async () => {
  const cases: { name: string; fetchImpl: FetchLike }[] = [
    {
      name: "timeout",
      fetchImpl: () => Promise.reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })),
    },
    { name: "5xx", fetchImpl: async () => new Response("no", { status: 503 }) },
    { name: "4xx", fetchImpl: async () => new Response("no", { status: 401 }) },
  ];
  for (const entry of cases) {
    let webhookCalls = 0;
    const handlerDeps = deps({
      fetchImpl: async (url, init) => {
        if (url === WEBHOOK_URL) webhookCalls += 1;
        return entry.fetchImpl(url, init);
      },
    });
    const response = await ask(handlerDeps);
    const body = await response.text();
    assert.equal(response.status >= 500, true, entry.name);
    assert.equal(body.includes(ERRORS.speechFailed), true, entry.name);
    assert.equal(body.includes(ELEVEN_KEY), false, entry.name);
    assert.equal(webhookCalls, 0, entry.name);
  }
});

test("webhook failure kinds return a clear error to the radio", async () => {
  const cases: { name: string; webhook: FetchLike }[] = [
    {
      name: "timeout",
      webhook: () => Promise.reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })),
    },
    { name: "5xx", webhook: async () => new Response("no", { status: 503 }) },
    { name: "4xx", webhook: async () => new Response("no", { status: 401 }) },
  ];
  for (const entry of cases) {
    const handlerDeps = deps({
      fetchImpl: async (url, init) => {
        if (url === STT_URL) return jsonResponse({ text: "Hello there", language_code: "en" });
        return entry.webhook(url, init);
      },
    });
    const response = await ask(handlerDeps);
    const body = await response.text();
    assert.equal(response.status >= 500, true, entry.name);
    assert.equal(body.includes(ERRORS.webhookFailed), true, entry.name);
    assert.equal(body.includes(WEBHOOK_SECRET), false, entry.name);
  }
});

test("text-to-speech failure kinds do not store partial audio", async () => {
  const cases: { name: string; tts: FetchLike }[] = [
    {
      name: "timeout",
      tts: () => Promise.reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })),
    },
    { name: "5xx", tts: async () => new Response("no", { status: 503 }) },
    { name: "4xx", tts: async () => new Response("no", { status: 422 }) },
  ];
  for (const entry of cases) {
    const handlerDeps = deps({
      fetchImpl: async (url, init) => {
        if (url === STT_URL) return jsonResponse({ text: "Hello there", language_code: "en" });
        if (url === WEBHOOK_URL) return new Response(null, { status: 202 });
        return entry.tts(url, init);
      },
    });
    await ask(handlerDeps);
    const spoken = await callback(handlerDeps, { request_id: "req-1", text: "Hello back." });
    const audio = await fetchAudio(handlerDeps);
    const body = await audio.text();
    assert.equal(spoken.status >= 500, true, entry.name);
    assert.equal(audio.status, 502, entry.name);
    assert.equal(body.includes(ERRORS.speakFailed), true, entry.name);
    assert.equal(body.includes(ELEVEN_KEY), false, entry.name);
  }
});

test("missing secrets fail closed and do not call cloud speech", async () => {
  let called = false;
  const handlerDeps = deps({
    env: envMap({ ELEVENLABS_API_KEY: "" }),
    fetchImpl: async () => {
      called = true;
      return new Response(null, { status: 200 });
    },
  });
  const response = await ask(handlerDeps);
  assert.equal(response.status, 503);
  assert.equal(await response.text(), JSON.stringify({ error: ERRORS.notConfigured }));
  assert.equal(called, false);
});

test("the callback refuses a missing secret, a wrong secret, and an unknown request", async () => {
  const handlerDeps = deps({ fetchImpl: cloudFetch() });
  await ask(handlerDeps);
  const missing = await callback(handlerDeps, { request_id: "req-1", text: "Hi." }, null);
  const wrong = await callback(handlerDeps, { request_id: "req-1", text: "Hi." }, "other-secret");
  const unknown = await callback(handlerDeps, { request_id: "other", text: "Hi." });
  assert.equal(missing.status, 401);
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 404);
});

test("a verified callback is accepted once and a late callback is refused", async () => {
  let now = 1_000;
  const handlerDeps = deps({
    now: () => now,
    fetchImpl: cloudFetch(),
  });
  await ask(handlerDeps);
  assert.equal((await callback(handlerDeps, { request_id: "req-1", text: "Hello back." })).status, 200);
  assert.equal((await callback(handlerDeps, { request_id: "req-1", text: "Again." })).status, 409);

  const lateDeps = deps({
    createId: () => "req-late",
    now: () => now,
    fetchImpl: cloudFetch(),
    store: createMemoryStore(),
  });
  await ask(lateDeps);
  now += CALLBACK_WAIT_MS + 1;
  const late = await callback(lateDeps, { request_id: "req-late", text: "Too late." });
  const audio = await fetchAudio(lateDeps, "req-late");
  assert.equal(late.status, 410);
  assert.equal(audio.status, 504);
  assert.equal(await audio.text(), JSON.stringify({ error: ERRORS.webhookTimeout }));
});

test("the supabase store writes and reads reply rows without putting secrets in the query", async () => {
  const calls: { url: string; method: string; authorization: string | null }[] = [];
  const store = createSupabaseStore({
    url: "https://project.supabase.co",
    serviceKey: "service-role-secret",
    fetchImpl: async (url, init) => {
      calls.push({
        url,
        method: init?.method ?? "GET",
        authorization: new Headers(init?.headers).get("authorization"),
      });
      if ((init?.method ?? "GET") === "GET") {
        return jsonResponse([
          {
            request_id: "req-1",
            device_id: "radio-a",
            status: "waiting",
            language: "en",
            error: null,
            audio_base64: null,
            created_at_ms: 1000,
          },
        ]);
      }
      return new Response(null, { status: 201 });
    },
  });
  await store.create({
    requestId: "req-1",
    deviceId: "radio-a",
    status: "waiting",
    language: "en",
    error: null,
    audio: null,
    createdAt: 1000,
  });
  const row = await store.get("req-1");
  assert.equal(row?.requestId, "req-1");
  assert.equal(calls[0]?.url, "https://project.supabase.co/rest/v1/radio_replies");
  assert.equal(calls[0]?.authorization, "Bearer service-role-secret");
  assert.equal(calls[1]?.url.includes("service-role-secret"), false);
});

test("unpaired radios are refused and replies stay with the owning radio", async () => {
  let cloudCalls = 0;
  const store = createMemoryStore();
  const handlerDeps = deps({
    store,
    fetchImpl: async (url, init) => {
      cloudCalls += 1;
      return cloudFetch()(url, init);
    },
  });

  const missingAsk = await ask(handlerDeps, pcm(), null);
  const badAsk = await ask(handlerDeps, pcm(), "wrong-token");
  const revokedAsk = await ask(handlerDeps, pcm(), TOKEN_REVOKED);
  const missingAudio = await fetchAudio(handlerDeps, "req-1", null);
  const badAudio = await fetchAudio(handlerDeps, "req-1", "wrong-token");
  const revokedAudio = await fetchAudio(handlerDeps, "req-1", TOKEN_REVOKED);
  assert.equal(missingAsk.status, 401);
  assert.equal(badAsk.status, 401);
  assert.equal(revokedAsk.status, 401);
  assert.equal(missingAudio.status, 401);
  assert.equal(badAudio.status, 401);
  assert.equal(revokedAudio.status, 401);
  assert.equal(cloudCalls, 0);

  assert.equal((await ask(handlerDeps)).status, 202);
  const pendingOther = await fetchAudio(handlerDeps, "req-1", TOKEN_B);
  const pendingUnknown = await fetchAudio(handlerDeps, "missing", TOKEN_B);
  assert.equal(pendingOther.status, 404);
  assert.equal(pendingUnknown.status, 404);
  assert.equal(await pendingOther.text(), await pendingUnknown.text());
  assert.equal((await store.get("req-1"))?.status, "waiting");
  assert.equal((await callback(handlerDeps, { request_id: "req-1", text: "It is three." })).status, 200);
  const own = await fetchAudio(handlerDeps, "req-1", TOKEN_A);
  const other = await fetchAudio(handlerDeps, "req-1", TOKEN_B);
  const unknown = await fetchAudio(handlerDeps, "missing", TOKEN_B);
  assert.equal(own.status, 200);
  assert.equal(other.status, 404);
  assert.equal(unknown.status, 404);
  assert.equal(await other.text(), await unknown.text());
  const row = await store.get("req-1");
  assert.equal(row?.deviceId, "radio-a");
  assert.equal(row?.status, "ready");
});

test("ask rate limits return 429 before any cloud call", async () => {
  let cloudCalls = 0;
  let nextId = 0;
  const handlerDeps = deps({
    createId: () => {
      nextId += 1;
      return `req-${nextId}`;
    },
    fetchImpl: async (url, init) => {
      cloudCalls += 1;
      return cloudFetch()(url, init);
    },
  });

  for (let index = 0; index < PER_RADIO_ASK_LIMIT; index += 1) {
    assert.equal((await ask(handlerDeps)).status, 202);
  }
  const limited = await ask(handlerDeps);
  assert.equal(limited.status, 429);
  assert.equal(cloudCalls, PER_RADIO_ASK_LIMIT * 2);

  const parallelDeps = deps({
    createId: () => crypto.randomUUID(),
    fetchImpl: cloudFetch(),
    rateLimit: createMemoryRateLimit(),
    store: createMemoryStore(),
  });
  const parallel = await Promise.all(Array.from({ length: PER_RADIO_ASK_LIMIT + 3 }, () => ask(parallelDeps)));
  assert.equal(parallel.filter((response) => response.status === 202).length, PER_RADIO_ASK_LIMIT);
  assert.equal(parallel.filter((response) => response.status === 429).length, 3);

  let globalId = 0;
  const sharedLimit = createMemoryRateLimit();
  const radioA = deps({
    createId: () => {
      globalId += 1;
      return `a-${globalId}`;
    },
    fetchImpl: cloudFetch(),
    rateLimit: sharedLimit,
    store: createMemoryStore(),
  });
  const radioB = deps({
    createId: () => {
      globalId += 1;
      return `b-${globalId}`;
    },
    fetchImpl: cloudFetch(),
    rateLimit: sharedLimit,
    store: radioA.store,
  });
  for (let index = 0; index < PER_RADIO_ASK_LIMIT; index += 1) {
    assert.equal((await ask(radioA, pcm(), TOKEN_A)).status, 202);
  }
  const remaining = GLOBAL_ASK_LIMIT - PER_RADIO_ASK_LIMIT;
  for (let index = 0; index < remaining; index += 1) {
    assert.equal((await ask(radioB, pcm(), TOKEN_B)).status, 202);
  }
  assert.equal((await ask(radioB, pcm(), TOKEN_B)).status, 429);
});

test("an over-long bot answer is refused before text-to-speech", async () => {
  let ttsCalls = 0;
  const handlerDeps = deps({
    fetchImpl: async (url, init) => {
      if (url === TTS_URL) ttsCalls += 1;
      return cloudFetch()(url, init);
    },
  });
  await ask(handlerDeps);
  const tooLong = await callback(handlerDeps, { request_id: "req-1", text: "A".repeat(MAX_SPOKEN_CHARS + 1) });
  assert.equal(tooLong.status, 400);
  assert.equal(ttsCalls, 0);

  const shortDeps = deps({
    createId: () => "req-short",
    fetchImpl: async (url, init) => {
      if (url === TTS_URL) ttsCalls += 1;
      return cloudFetch()(url, init);
    },
    store: createMemoryStore(),
  });
  await ask(shortDeps);
  assert.equal((await callback(shortDeps, { request_id: "req-short", text: "It is three. All is well." })).status, 200);
  assert.equal(ttsCalls, 1);
});

test("concurrent callbacks speak once and expired rows never become ready", async () => {
  let ttsCalls = 0;
  let releaseTts = (): void => undefined;
  const ttsGate = new Promise<void>((resolve) => {
    releaseTts = resolve;
  });
  const store = createMemoryStore();
  const handlerDeps = deps({
    store,
    fetchImpl: async (url, init) => {
      if (url === TTS_URL) {
        ttsCalls += 1;
        await ttsGate;
        return new Response(new Uint8Array([1]), { status: 200 });
      }
      return cloudFetch()(url, init);
    },
  });
  await ask(handlerDeps);
  const first = callback(handlerDeps, { request_id: "req-1", text: "It is three." });
  const second = callback(handlerDeps, { request_id: "req-1", text: "It is four." });
  await new Promise((resolve) => setTimeout(resolve, 20));
  releaseTts();
  const results = await Promise.all([first, second]);
  const statuses = results.map((response) => response.status).sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(ttsCalls, 1);

  let expireNow = 1_000;
  let ttsAfterExpire = 0;
  const expireStore = createMemoryStore();
  const expireDeps = deps({
    store: expireStore,
    createId: () => "req-wait",
    now: () => expireNow,
    fetchImpl: async (url, init) => {
      if (url === TTS_URL) ttsAfterExpire += 1;
      return cloudFetch()(url, init);
    },
  });
  await ask(expireDeps);
  expireNow += CALLBACK_WAIT_MS + 1;
  assert.equal((await fetchAudio(expireDeps, "req-wait")).status, 504);
  assert.equal((await expireStore.get("req-wait"))?.status, "expired");
  assert.equal((await callback(expireDeps, { request_id: "req-wait", text: "Too late." })).status, 410);
  assert.equal((await expireStore.get("req-wait"))?.status, "expired");
  assert.equal(ttsAfterExpire, 0);

  for (const ttsOk of [true, false]) {
    let speakNow = 1_000;
    let releaseSpeak = (): void => undefined;
    const speakGate = new Promise<void>((resolve) => {
      releaseSpeak = resolve;
    });
    const speakStore = createMemoryStore();
    const speakDeps = deps({
      store: speakStore,
      createId: () => (ttsOk ? "req-tts-ok" : "req-tts-fail"),
      now: () => speakNow,
      fetchImpl: async (url, init) => {
        if (url === TTS_URL) {
          await speakGate;
          return ttsOk ? new Response(new Uint8Array([7]), { status: 200 }) : new Response("no", { status: 503 });
        }
        return cloudFetch()(url, init);
      },
    });
    const speakId = ttsOk ? "req-tts-ok" : "req-tts-fail";
    await ask(speakDeps);
    const speaking = callback(speakDeps, { request_id: speakId, text: "It is three." });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await speakStore.get(speakId))?.status, "speaking");
    speakNow += CALLBACK_WAIT_MS + 1;
    assert.equal((await fetchAudio(speakDeps, speakId)).status, 504);
    releaseSpeak();
    await speaking;
    assert.equal((await speakStore.get(speakId))?.status, "expired");
    assert.equal((await fetchAudio(speakDeps, speakId)).status, 504);
  }

  const rest = mockReplyRest();
  let restTts = 0;
  let releaseRest = (): void => undefined;
  const restGate = new Promise<void>((resolve) => {
    releaseRest = resolve;
  });
  const restDeps = deps({
    store: createSupabaseStore({
      url: "https://project.supabase.co",
      serviceKey: "service-role-secret",
      fetchImpl: rest.fetchImpl,
    }),
    fetchImpl: async (url, init) => {
      if (url === TTS_URL) {
        restTts += 1;
        await restGate;
        return new Response(new Uint8Array([1]), { status: 200 });
      }
      return cloudFetch()(url, init);
    },
  });
  await ask(restDeps);
  const restFirst = callback(restDeps, { request_id: "req-1", text: "It is three." });
  const restSecond = callback(restDeps, { request_id: "req-1", text: "It is four." });
  await new Promise((resolve) => setTimeout(resolve, 20));
  releaseRest();
  const restResults = await Promise.all([restFirst, restSecond]);
  assert.deepEqual(
    restResults.map((response) => response.status).sort(),
    [200, 409],
  );
  assert.equal(restTts, 1);
});

test("a finished early answer survives a later webhook failure", async () => {
  let releaseWebhook = (): void => undefined;
  const webhookGate = new Promise<void>((resolve) => {
    releaseWebhook = resolve;
  });
  const store = createMemoryStore();
  const handlerDeps = deps({
    store,
    fetchImpl: async (url, init) => {
      if (url === WEBHOOK_URL) {
        await webhookGate;
        return new Response("no", { status: 503 });
      }
      return cloudFetch()(url, init);
    },
  });
  const asking = ask(handlerDeps);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await callback(handlerDeps, { request_id: "req-1", text: "It is three." })).status, 200);
  releaseWebhook();
  const asked = await asking;
  assert.equal(asked.status, 202);
  assert.equal((await store.get("req-1"))?.status, "ready");
  assert.equal((await fetchAudio(handlerDeps)).status, 200);
});

test("the supabase store updates a reply only while the expected status still matches", async () => {
  const rows = new Map<string, Record<string, unknown>>();
  const store = createSupabaseStore({
    url: "https://project.supabase.co",
    serviceKey: "service-role-secret",
    fetchImpl: async (url, init) => {
      const method = init?.method ?? "GET";
      if (method === "POST") {
        const row = JSON.parse(String(init?.body)) as Record<string, unknown>;
        rows.set(String(row.request_id), row);
        return new Response(null, { status: 201 });
      }
      if (method === "GET") {
        const id = new URL(url).searchParams.get("request_id")?.replace("eq.", "") ?? "";
        const row = rows.get(id);
        return jsonResponse(row === undefined ? [] : [row]);
      }
      const parsed = new URL(url);
      const id = parsed.searchParams.get("request_id")?.replace("eq.", "") ?? "";
      const from = parsed.searchParams.get("status")?.replace("eq.", "") ?? "";
      const current = rows.get(id);
      if (current === undefined || current.status !== from) return jsonResponse([]);
      const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
      rows.set(id, patch);
      return jsonResponse([patch]);
    },
  });
  await store.create({
    requestId: "req-1",
    deviceId: "radio-a",
    status: "waiting",
    language: "en",
    error: null,
    audio: null,
    createdAt: 1000,
  });
  assert.equal(await store.updateIf("req-1", "waiting", { status: "speaking" }), true);
  assert.equal(await store.updateIf("req-1", "waiting", { status: "failed" }), false);
  assert.equal((await store.get("req-1"))?.status, "speaking");
});

test("oversized audio is refused and a non-https webhook is not used", async () => {
  let cloudCalls = 0;
  const handlerDeps = deps({
    fetchImpl: async () => {
      cloudCalls += 1;
      return new Response(null, { status: 200 });
    },
  });
  const huge = new Uint8Array(new ArrayBuffer(AUDIO_BODY_LIMIT + 1));
  const oversized = await ask(handlerDeps, huge);
  assert.equal(oversized.status, 413);

  let cancelled = false;
  const hanging = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(AUDIO_BODY_LIMIT + 1));
    },
    cancel() {
      cancelled = true;
    },
  });
  const streamed = await Promise.race([
    handleRadioRequest(
      new Request("https://radio.example/functions/v1/radio-days", {
        method: "POST",
        headers: { "content-type": "audio/pcm", authorization: `Bearer ${TOKEN_A}` },
        body: hanging,
        duplex: "half",
      } as RequestInit),
      handlerDeps,
    ),
    new Promise<Response>((_, reject) => {
      setTimeout(() => reject(new Error("body read did not abort")), 1_000);
    }),
  ]);
  assert.equal(streamed.status, 413);
  assert.equal(cancelled, true);
  const wrongType = await ask(handlerDeps, pcm(), TOKEN_A, "text/plain");
  assert.equal(wrongType.status, 415);
  const insecure = deps({
    env: envMap({ RADIO_DAYS_WEBHOOK_URL: "http://webhook.example/hook" }),
    fetchImpl: async () => {
      cloudCalls += 1;
      return new Response(null, { status: 200 });
    },
  });
  assert.equal((await ask(insecure)).status, 503);
  assert.equal(cloudCalls, 0);
  assert.equal(readStoreConfig((name) => (name === "SUPABASE_URL" ? "http://project.supabase.co" : "key")), null);
  assert.deepEqual(
    readStoreConfig((name) => {
      if (name === "SUPABASE_URL") return "https://project.supabase.co";
      if (name === "SUPABASE_SECRET_KEYS") return JSON.stringify({ default: "secret-key" });
      return undefined;
    }),
    { url: "https://project.supabase.co", serviceKey: "secret-key" },
  );
});

test("the reply migration grants the table to service_role and keeps client roles out", () => {
  const sql = readFileSync(new URL("../supabase/migrations/20261230160000_radio_replies.sql", import.meta.url), "utf8");
  assert.match(sql, /grant select, insert, update on table public\.radio_replies to service_role;/);
  assert.match(sql, /revoke all on table public\.radio_replies from anon, authenticated;/);
  assert.match(sql, /device_id text not null/);
  assert.match(sql, /enable row level security/);
});

test("the supabase rate limiter asks the database function before allowing a call", async () => {
  const calls: unknown[] = [];
  const limiter = createSupabaseRateLimit({
    url: "https://project.supabase.co",
    serviceKey: "service-role-secret",
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) as unknown });
      return jsonResponse(calls.length <= PER_RADIO_ASK_LIMIT);
    },
  });
  assert.equal(await limiter.take("radio-a", 1000), true);
  assert.equal((calls[0] as { url: string }).url, "https://project.supabase.co/rest/v1/rpc/take_radio_ask");
});
