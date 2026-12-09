import assert from "node:assert/strict";
import test from "node:test";

import { resolveConfig } from "../src/config.ts";
import { createMemorySession } from "../src/memory/voice.ts";
import type { MemoryStore } from "../src/memory/store.ts";
import { replyTo } from "../src/reply.ts";
import { EN } from "../src/messages.ts";

const config = resolveConfig("default");

test("replyTo calls only the local server named in the environment", async () => {
  let url = "";
  let authorization: string | null = "unset";
  let redirect: RequestRedirect | undefined;
  const called = await replyTo("Tell me a joke", config, 0, {
    RADIO_DAYS_PROVIDER_BASE_URL: "http://127.0.0.1:11434/v1",
    RADIO_DAYS_MODEL: "local-model",
    RADIO_DAYS_API_KEY: "fake-key",
  }, async (target, init) => {
    url = target;
    authorization = new Headers(init?.headers).get("authorization");
    redirect = init?.redirect;
    return Response.json({
      choices: [{ message: { content: "It is three." } }],
      usage: { total_tokens: 12 },
    });
  });

  assert.equal(called.calledModel, true);
  assert.equal(called.text, "It is three.");
  assert.equal(url.startsWith("http://127.0.0.1:11434/"), true);
  assert.equal(authorization, "Bearer fake-key");
  assert.equal(redirect, "manual");
});

test("replyTo does not call a public address, link-local, or a cloud URL", async () => {
  for (const baseUrl of [
    "https://chat.example/v1",
    "http://8.8.8.8/v1",
    "http://169.254.169.254/v1",
    "http://[fe80::1]/v1",
  ]) {
    let called = false;
    const result = await replyTo("Tell me a joke", config, 0, {
      RADIO_DAYS_PROVIDER_BASE_URL: baseUrl,
      RADIO_DAYS_MODEL: "local-model",
      RADIO_DAYS_API_KEY: "fake-key",
    }, async () => {
      called = true;
      return new Response("no");
    });

    assert.equal(called, false, baseUrl);
    assert.equal(result.calledModel, false, baseUrl);
    assert.equal(result.text, EN.modelRemote, baseUrl);
    assert.equal(result.text.includes("fake-key"), false, baseUrl);
  }
});

test("replyTo does not search for a general question, and a play request that includes a stored note is refused", async () => {
  const secret = "garage code 4821";
  const mail = "subject-marker-zz";
  const event = "title-marker-zz";
  const store = household([secret]);
  const urls: string[] = [];
  const general = await replyTo(
    "search for what you remember about bread",
    config,
    0,
    { ...localEnv, RADIO_DAYS_SEARCH_URL: "http://127.0.0.1:8080", RADIO_DAYS_SEARCH_TOKEN: "search-token" },
    async (target) => {
      urls.push(target);
      return Response.json({ choices: [{ message: { content: "OK." } }], usage: { total_tokens: 2 } });
    },
    createMemorySession(store),
    { protectedText: [mail, event] },
  );
  assert.equal(general.calledModel, true);
  assert.equal(general.stationUrl, undefined);
  assert.equal(general.text, "OK.");
  assert.equal(urls.some((url) => url.includes("/search")), false);
  assert.equal(urls.some((url) => url.includes(secret)), false);
  assert.equal(general.text.includes(secret), false);

  urls.length = 0;
  const leaked = await replyTo(
    `play ${secret}`,
    config,
    0,
    { ...localEnv, RADIO_DAYS_SEARCH_URL: "http://127.0.0.1:8080" },
    async (target) => {
      urls.push(target);
      return new Response("no");
    },
    createMemorySession(store),
    { protectedText: [mail, event] },
  );
  assert.equal(urls.length, 0);
  assert.equal(leaked.calledModel, false);
  assert.equal(leaked.text, EN.failed);
  assert.equal(leaked.text.includes(secret), false);
  assert.equal(leaked.text.includes(mail), false);
});

test("replyTo searches for turn on P1", async () => {
  const urls: string[] = [];
  const played = await replyTo("turn on P1", config, 0, {
    ...localEnv,
    RADIO_DAYS_SEARCH_URL: "http://127.0.0.1:8080",
  }, async (target) => {
    urls.push(target);
    if (target.includes("/search")) {
      return Response.json({ results: [{ title: "P1", content: "Live.", url: "https://streams.example/p1" }] });
    }
    return new Response(null, { status: 200, headers: { "icy-name": "P1" } });
  }, null, {
    lookupHost: async () => ["203.0.113.10"],
  });
  assert.equal(played.stationUrl, "https://streams.example/p1");
  assert.equal(new URL(urls[0] ?? "").searchParams.get("q"), "P1");
  assert.equal(urls.some((url) => url.includes("/chat/completions")), false);
});

test("replyTo does not call the model when the speech provider is not local", async () => {
  for (const env of [
    { RADIO_DAYS_TTS: "cartesia" },
    { RADIO_DAYS_TTS: "soniox" },
    { RADIO_DAYS_TTS: "kokoro", RADIO_DAYS_TTS_BASE_URL: "https://speech.example/v1" },
    { RADIO_DAYS_TTS_BASE_URL: "http://8.8.8.8/v1" },
  ]) {
    let fetched = false;
    const result = await replyTo(
      "what time is it",
      config,
      0,
      {
        ...env,
        RADIO_DAYS_PROVIDER_BASE_URL: "http://127.0.0.1:11434/v1",
        RADIO_DAYS_MODEL: "local-model",
      },
      async () => {
        fetched = true;
        return new Response("no");
      },
    );
    assert.equal(fetched, false);
    assert.equal(result.calledModel, false);
    assert.equal(result.text, EN.speechRemote);
  }
});

test("replyTo still calls the local chat model when Kokoro is on the home server", async () => {
  let url = "";
  const result = await replyTo(
    "Tell me a joke",
    config,
    0,
    {
      RADIO_DAYS_PROVIDER_BASE_URL: "http://127.0.0.1:11434/v1",
      RADIO_DAYS_MODEL: "local-model",
      RADIO_DAYS_TTS: "kokoro",
      RADIO_DAYS_TTS_BASE_URL: "http://127.0.0.1:8880/v1",
    },
    async (target) => {
      url = target;
      return Response.json({ choices: [{ message: { content: "It is three." } }], usage: { total_tokens: 4 } });
    },
  );

  assert.equal(result.calledModel, true);
  assert.equal(result.text, "It is three.");
  assert.equal(url.startsWith("http://127.0.0.1:11434/"), true);
  assert.equal(url.includes("8880"), false);
});

test("replyTo does not call the model when speech would leave the house", async () => {
  let fetched = false;
  const result = await replyTo(
    "what time is it",
    config,
    0,
    localEnv,
    async () => {
      fetched = true;
      return new Response("no");
    },
    null,
    { speech: { kind: "http", url: "https://speech.example/v1" } },
  );
  assert.equal(fetched, false);
  assert.equal(result.calledModel, false);
  assert.equal(result.text, EN.speechRemote);
});

const localEnv = {
  RADIO_DAYS_PROVIDER_BASE_URL: "http://127.0.0.1:11434/v1",
  RADIO_DAYS_MODEL: "local-model",
  RADIO_DAYS_API_KEY: "fake-key",
};

function household(memories: readonly string[]): MemoryStore {
  const items = memories.map((text, index) => ({ id: `mem-${index + 1}`, kind: "memory" as const, text }));
  return {
    async list() {
      return items.map((item) => ({ ...item }));
    },
    async save() {
      return { ok: false, error: EN.failed };
    },
    async delete() {
      return false;
    },
    async recall() {
      return [];
    },
  };
}
