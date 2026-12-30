import assert from "node:assert/strict";
import test from "node:test";

import {
  CALLBACK_WAIT_MS,
  ERRORS,
  STT_MODEL_ID,
  STT_URL,
  TTS_MODEL_ID,
  TTS_URL,
  createMemoryStore,
  createSupabaseStore,
  handleRadioRequest,
  type FetchLike,
  type HandlerDeps,
  type ReplyStore,
} from "../supabase/functions/radio-days/handler.ts";

const ELEVEN_KEY = "eleven-secret-key";
const WEBHOOK_SECRET = "webhook-secret";
const CALLBACK_SECRET = "callback-secret";
const WEBHOOK_URL = "https://webhook.example/hook";
const CALLBACK_URL = "https://radio.example/functions/v1/radio-days/callback";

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

function deps(overrides: Partial<HandlerDeps> & { fetchImpl: FetchLike; store?: ReplyStore }): HandlerDeps {
  return {
    env: envMap(),
    store: overrides.store ?? createMemoryStore(),
    createId: () => "req-1",
    now: () => 1_000,
    ...overrides,
  };
}

async function ask(handlerDeps: HandlerDeps, body: Uint8Array<ArrayBuffer> = pcm()): Promise<Response> {
  return handleRadioRequest(
    new Request("https://radio.example/functions/v1/radio-days", {
      method: "POST",
      headers: { "content-type": "audio/pcm" },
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

async function fetchAudio(handlerDeps: HandlerDeps, requestId = "req-1"): Promise<Response> {
  return handleRadioRequest(
    new Request(`https://radio.example/functions/v1/radio-days/audio?request_id=${requestId}`),
    handlerDeps,
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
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
  let spoken: unknown = null;
  const store = createMemoryStore();
  const handlerDeps = deps({
    store,
    fetchImpl: async (url, init) => {
      if (url === STT_URL) {
        return jsonResponse({ text: "What time is it?", language_code: "eng", language_probability: 0.9 });
      }
      if (url === WEBHOOK_URL) return new Response(null, { status: 202 });
      if (url === TTS_URL) {
        spoken = JSON.parse(String(init?.body)) as unknown;
        assert.equal(new Headers(init?.headers).get("xi-api-key"), ELEVEN_KEY);
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      }
      throw new Error(`unexpected ${url}`);
    },
  });

  assert.equal((await ask(handlerDeps)).status, 202);
  const pending = await fetchAudio(handlerDeps);
  assert.equal(pending.status, 202);

  const accepted = await callback(handlerDeps, {
    request_id: "req-1",
    text: "**It is three.** See https://example.com",
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(spoken, {
    text: "It is three. See",
    model_id: TTS_MODEL_ID,
    language_code: "en",
  });

  const audio = await fetchAudio(handlerDeps);
  assert.equal(audio.status, 200);
  assert.equal(audio.headers.get("content-type"), "audio/L16; rate=16000; channels=1");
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
  const handlerDeps = deps({
    fetchImpl: async (url) => {
      if (url === STT_URL) return jsonResponse({ text: "Hello there", language_code: "en" });
      return new Response(null, { status: 202 });
    },
  });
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
    fetchImpl: async (url) => {
      if (url === STT_URL) return jsonResponse({ text: "Hello there", language_code: "en" });
      if (url === WEBHOOK_URL) return new Response(null, { status: 202 });
      return new Response(new Uint8Array([7]), { status: 200 });
    },
  });
  await ask(handlerDeps);
  assert.equal((await callback(handlerDeps, { request_id: "req-1", text: "Hello back." })).status, 200);
  assert.equal((await callback(handlerDeps, { request_id: "req-1", text: "Again." })).status, 409);

  const lateDeps = deps({
    createId: () => "req-late",
    now: () => now,
    fetchImpl: handlerDeps.fetchImpl,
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
