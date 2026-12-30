import assert from "node:assert/strict";
import test from "node:test";

import { botCompleter } from "../src/bot-reply.ts";
import { startCallbackServer } from "../src/callback-server.ts";
import { acceptHouseSession } from "../src/house-server.ts";
import { EN } from "../src/messages.ts";
import { PendingReplies, RequestCancelled } from "../src/pending-replies.ts";
import { isCallbackUrl, isWebhookUrl, readBotConfig } from "../src/webhook.ts";

const SECRET = "callback-secret";
const WEBHOOK_SECRET = "webhook-secret";

function botEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    RADIO_DAYS_WEBHOOK_URL: "https://webhook.example/hook",
    RADIO_DAYS_WEBHOOK_SECRET: WEBHOOK_SECRET,
    RADIO_DAYS_CALLBACK_URL: "https://radio.example/callback",
    RADIO_DAYS_CALLBACK_SECRET: SECRET,
    RADIO_DAYS_WEBHOOK_TIMEOUT_MS: "5000",
    ...overrides,
  };
}

function tone(): Buffer {
  const pcm = Buffer.alloc(16_000 * 2 * 2);
  for (let index = 0; index < pcm.length; index += 2) pcm.writeInt16LE(8_000, index);
  return pcm;
}

async function postCallback(
  url: string,
  body: unknown,
  secret: string | null,
): Promise<{ status: number; body: string }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (secret !== null) headers.authorization = `Bearer ${secret}`;
  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: response.status, body: await response.text() };
}

test("webhook and callback addresses are checked before use", () => {
  assert.equal(isWebhookUrl("https://api2.cursor.sh/automations/webhook/abc"), true);
  assert.equal(isWebhookUrl("http://127.0.0.1:9/hook"), true);
  assert.equal(isWebhookUrl("http://webhook.example/hook"), false);
  assert.equal(isWebhookUrl("https://user:pass@webhook.example/hook"), false);
  assert.equal(isCallbackUrl("https://radio.example/callback"), true);
  assert.equal(isCallbackUrl("http://radio.example/callback"), false);
  assert.equal(readBotConfig(botEnv())?.timeoutMs, 5000);
  assert.equal(readBotConfig(botEnv({ RADIO_DAYS_CALLBACK_SECRET: "" })), null);
});

test("a transcribed question is posted with a request id and callback url", async () => {
  const pending = new PendingReplies();
  let posted: { url: string; authorization: string | null; body: unknown; redirect: RequestRedirect | undefined } | null =
    null;
  const complete = botCompleter({
    env: botEnv(),
    pending,
    tokenCap: 4_000,
    createId: () => "req-1",
    fetchImpl: async (url, init) => {
      posted = {
        url,
        authorization: new Headers(init?.headers).get("authorization"),
        body: JSON.parse(String(init?.body)) as unknown,
        redirect: init?.redirect,
      };
      queueMicrotask(() => {
        pending.deliver("req-1", { text: "Klockan är tre.", action: null });
      });
      return new Response(null, { status: 202 });
    },
  });

  const reply = await complete("Vad är klockan?", 0);
  assert.equal(reply.text, "Klockan är tre.");
  assert.equal(reply.calledModel, true);
  assert.deepEqual(posted, {
    url: "https://webhook.example/hook",
    authorization: `Bearer ${WEBHOOK_SECRET}`,
    body: {
      transcript: "Vad är klockan?",
      request_id: "req-1",
      callback_url: "https://radio.example/callback",
    },
    redirect: "manual",
  });
});

test("webhook failure kinds speak a short English error", async () => {
  const cases: { name: string; fetchImpl: () => Promise<Response> }[] = [
    {
      name: "timeout",
      fetchImpl: () => Promise.reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })),
    },
    { name: "5xx", fetchImpl: async () => new Response("no", { status: 503 }) },
    { name: "4xx", fetchImpl: async () => new Response("no", { status: 401 }) },
  ];
  for (const entry of cases) {
    const pending = new PendingReplies();
    const complete = botCompleter({
      env: botEnv(),
      pending,
      tokenCap: 4_000,
      fetchImpl: entry.fetchImpl,
    });
    const reply = await complete("Vad är klockan?", 0);
    assert.equal(reply.text, EN.webhookFailed, entry.name);
    assert.equal(reply.calledModel, false, entry.name);
    assert.equal(reply.text.includes(WEBHOOK_SECRET), false, entry.name);
  }
});

test("a missing bot config fails closed and does not call the webhook", async () => {
  let called = false;
  const complete = botCompleter({
    env: {},
    pending: new PendingReplies(),
    tokenCap: 4_000,
    fetchImpl: async () => {
      called = true;
      return new Response(null, { status: 202 });
    },
  });
  const reply = await complete("Vad är klockan?", 0);
  assert.equal(called, false);
  assert.equal(reply.text, EN.webhookMissing);
});

test("the callback refuses a missing secret, a wrong secret, and a missing config", async () => {
  const pending = new PendingReplies();
  const waiting = pending.wait("req-1", 5_000);
  const server = await startCallbackServer({
    host: "127.0.0.1",
    port: 0,
    secret: SECRET,
    callbackUrl: "https://radio.example/callback",
    pending,
  });
  const closed = await startCallbackServer({
    host: "127.0.0.1",
    port: 0,
    secret: "",
    callbackUrl: "https://radio.example/callback",
    pending,
  });
  try {
    const missing = await postCallback(server.url, { request_id: "req-1", text: "Hej." }, null);
    const wrong = await postCallback(server.url, { request_id: "req-1", text: "Hej." }, "other-secret");
    const unconfigured = await postCallback(closed.url, { request_id: "req-1", text: "Hej." }, SECRET);
    assert.equal(missing.status, 401);
    assert.equal(wrong.status, 401);
    assert.equal(unconfigured.status, 503);
    pending.cancel("req-1");
    await waiting.catch(() => undefined);
  } finally {
    await server.close();
    await closed.close();
  }
});

test("a verified callback is spoken once for the matching request id", async () => {
  const pending = new PendingReplies();
  const spoken: string[] = [];
  const server = await startCallbackServer({
    host: "127.0.0.1",
    port: 0,
    secret: SECRET,
    callbackUrl: "https://radio.example/callback",
    pending,
  });
  try {
    const complete = botCompleter({
      env: botEnv(),
      pending,
      tokenCap: 4_000,
      createId: () => "req-speak",
      fetchImpl: async () => {
        const accepted = await postCallback(server.url, { request_id: "req-speak", text: "Klockan är tre." }, SECRET);
        assert.equal(accepted.status, 200);
        return new Response(null, { status: 202 });
      },
    });
    await acceptHouseSession({
      messages: (async function* frames() {
        yield JSON.stringify({ type: "audio", pcmBase64: tone().toString("base64") });
        yield JSON.stringify({ type: "end" });
      })(),
      send: () => undefined,
      transcribe: async () => "Vad är klockan?",
      complete,
      speak: async (text) => {
        spoken.push(text);
        return { pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 };
      },
    });
    const duplicate = await postCallback(server.url, { request_id: "req-speak", text: "Igen." }, SECRET);
    const unknown = await postCallback(server.url, { request_id: "other", text: "Nej." }, SECRET);
    assert.deepEqual(spoken, ["Klockan är tre."]);
    assert.equal(duplicate.status, 409);
    assert.equal(unknown.status, 404);
  } finally {
    await server.close();
  }
});

test("an unknown, expired, or cancelled request id is not spoken", async () => {
  const pending = new PendingReplies();
  const spoken: string[] = [];
  const server = await startCallbackServer({
    host: "127.0.0.1",
    port: 0,
    secret: SECRET,
    callbackUrl: "https://radio.example/callback",
    pending,
  });
  try {
    const unknown = await postCallback(server.url, { request_id: "missing", text: "Hej." }, SECRET);
    assert.equal(unknown.status, 404);

    const expiredWait = pending.wait("late", 20);
    await expiredWait.catch(() => undefined);
    const expired = await postCallback(server.url, { request_id: "late", text: "För sent." }, SECRET);
    assert.equal(expired.status, 410);

    const cancelledWait = pending.wait("gone", 5_000);
    pending.cancel("gone");
    await cancelledWait.catch((error: unknown) => {
      assert.ok(error instanceof RequestCancelled);
    });
    const cancelled = await postCallback(server.url, { request_id: "gone", text: "Avbruten." }, SECRET);
    assert.equal(cancelled.status, 410);
    assert.deepEqual(spoken, []);
  } finally {
    await server.close();
  }
});

test("a callback timeout speaks that the reply did not arrive in time", async () => {
  const pending = new PendingReplies();
  const complete = botCompleter({
    env: botEnv({ RADIO_DAYS_WEBHOOK_TIMEOUT_MS: "1000" }),
    pending,
    tokenCap: 4_000,
    createId: () => "req-timeout",
    fetchImpl: async () => new Response(null, { status: 202 }),
  });
  const reply = await complete("Vad är klockan?", 0);
  assert.equal(reply.text, EN.webhookTimeout);
  assert.equal(pending.deliver("req-timeout", { text: "För sent.", action: null }).kind, "expired");
});

test("barge-in cancels the waiting request and a late callback is not spoken", async () => {
  const pending = new PendingReplies();
  const spoken: string[] = [];
  const replies: string[] = [];
  let posted = 0;
  let releasePost = (): void => undefined;
  const postedOnce = new Promise<void>((resolvePosted) => {
    releasePost = resolvePosted;
  });
  const server = await startCallbackServer({
    host: "127.0.0.1",
    port: 0,
    secret: SECRET,
    callbackUrl: "https://radio.example/callback",
    pending,
  });
  const complete = botCompleter({
    env: botEnv(),
    pending,
    tokenCap: 4_000,
    createId: () => "req-barge",
    fetchImpl: async () => {
      posted += 1;
      releasePost();
      return new Response(null, { status: 202 });
    },
  });
  try {
    const session = acceptHouseSession({
      messages: (async function* frames() {
        yield JSON.stringify({ type: "audio", pcmBase64: tone().toString("base64") });
        yield JSON.stringify({ type: "end" });
        await postedOnce;
        yield JSON.stringify({ type: "cancel" });
      })(),
      send: (frame) => {
        replies.push(frame.type);
      },
      transcribe: async () => "Vad är klockan?",
      complete,
      speak: async (text) => {
        spoken.push(text);
        return { pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 };
      },
    });
    await postedOnce;
    await session;
    const late = await postCallback(server.url, { request_id: "req-barge", text: "För sent." }, SECRET);
    assert.equal(posted, 1);
    assert.deepEqual(spoken, []);
    assert.equal(replies.includes("speech"), false);
    assert.equal(late.status, 410);
  } finally {
    await server.close();
  }
});

function watchUnhandled(): { reasons: unknown[]; stop: () => void } {
  const reasons: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    reasons.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  return {
    reasons,
    stop: () => {
      process.off("unhandledRejection", onUnhandled);
    },
  };
}

test("an already aborted wait rejects without hanging or posting", async () => {
  const pending = new PendingReplies();
  const abort = new AbortController();
  abort.abort();
  const started = Date.now();
  await assert.rejects(pending.wait("req-aborted", 5_000, abort.signal), (error: unknown) => {
    assert.ok(error instanceof RequestCancelled);
    return true;
  });
  assert.equal(Date.now() - started < 500, true);

  let posted = 0;
  const complete = botCompleter({
    env: botEnv(),
    pending,
    tokenCap: 4_000,
    fetchImpl: async () => {
      posted += 1;
      return new Response(null, { status: 202 });
    },
  });
  await assert.rejects(complete("Vad är klockan?", 0, abort.signal), (error: unknown) => {
    assert.ok(error instanceof RequestCancelled);
    return true;
  });
  assert.equal(posted, 0);
});

test("barge-in during an in-flight webhook POST does not crash", async () => {
  const pending = new PendingReplies();
  const abort = new AbortController();
  const watch = watchUnhandled();
  let releasePost = (): void => undefined;
  const posted = new Promise<void>((resolvePosted) => {
    releasePost = resolvePosted;
  });
  const complete = botCompleter({
    env: botEnv(),
    pending,
    tokenCap: 4_000,
    createId: () => "req-inflight",
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        releasePost();
        init?.signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      }),
  });
  try {
    const done = complete("Vad är klockan?", 0, abort.signal);
    await posted;
    abort.abort();
    await assert.rejects(done, (error: unknown) => {
      assert.ok(error instanceof RequestCancelled);
      return true;
    });
    await new Promise((resolveWait) => {
      setTimeout(resolveWait, 20);
    });
    assert.deepEqual(watch.reasons, []);
    assert.equal(pending.deliver("req-inflight", { text: "För sent.", action: null }).kind, "cancelled");
  } finally {
    watch.stop();
  }
});

test("a short reply timeout during a slow webhook POST does not crash", async () => {
  const pending = new PendingReplies();
  const watch = watchUnhandled();
  const complete = botCompleter({
    env: botEnv({ RADIO_DAYS_WEBHOOK_TIMEOUT_MS: "1000" }),
    pending,
    tokenCap: 4_000,
    createId: () => "req-slow",
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      }),
  });
  try {
    const reply = await complete("Vad är klockan?", 0);
    await new Promise((resolveWait) => {
      setTimeout(resolveWait, 20);
    });
    assert.equal(reply.text, EN.webhookTimeout);
    assert.deepEqual(watch.reasons, []);
    assert.equal(pending.deliver("req-slow", { text: "För sent.", action: null }).kind, "expired");
  } finally {
    watch.stop();
  }
});
