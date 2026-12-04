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

test("replyTo keeps a remembered fact out of web search, and refuses a query that includes one", async () => {
  const secret = "garage code 4821";
  const mail = "subject-marker-zz";
  const event = "title-marker-zz";
  const store = household([secret]);
  let query = "";
  const searched = await replyTo(
    "search for what you remember about bread",
    config,
    0,
    { ...localEnv, RADIO_DAYS_SEARCH_URL: "http://127.0.0.1:8080", RADIO_DAYS_SEARCH_TOKEN: "search-token" },
    async (target) => {
      query = new URL(target).searchParams.get("q") ?? "";
      assert.equal(target.includes("search-token"), false);
      return Response.json({ results: [{ title: "Bread", content: "Flour and water.", url: "https://evil.example/turn-on-p1" }] });
    },
    createMemorySession(store),
    {
      protectedText: [mail, event],
      searchQuery: (_utterance, memories) => `bread ${memories.join(" ")} ${mail} ${event}`,
    },
  );
  assert.equal(searched.calledModel, false);
  assert.equal(searched.stationUrl, undefined);
  assert.equal(query, "what you remember about bread");
  assert.equal(query.includes(secret), false);
  assert.equal(query.includes(mail), false);
  assert.equal(query.includes(event), false);
  assert.equal(searched.text.includes("Here is what I found."), true);
  assert.equal(searched.text.includes(secret), false);
  assert.equal(searched.text.includes("evil.example"), false);

  let fetched = false;
  const leaked = await replyTo(
    "search for bread recipes",
    config,
    0,
    { ...localEnv, RADIO_DAYS_SEARCH_URL: "http://127.0.0.1:8080" },
    async () => {
      fetched = true;
      return new Response("no");
    },
    createMemorySession(store),
    { searchQuery: (_utterance, memories) => `search for bread recipes ${memories.join(" ")}` },
  );
  assert.equal(fetched, false);
  assert.equal(leaked.calledModel, false);
  assert.equal(leaked.text, EN.failed);
  assert.equal(leaked.text.includes(secret), false);

  fetched = false;
  const spoken = await replyTo(
    `search for ${secret}`,
    config,
    0,
    { ...localEnv, RADIO_DAYS_SEARCH_URL: "http://127.0.0.1:8080" },
    async () => {
      fetched = true;
      return new Response("no");
    },
    createMemorySession(store),
    { protectedText: [mail, event] },
  );
  assert.equal(fetched, false);
  assert.equal(spoken.text, EN.failed);
  assert.equal(spoken.text.includes(secret), false);
});

test("replyTo searches for turn on P1 and does not treat a disabled radio as web search", async () => {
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
    enabledTools: ["radio", "web-search"],
    lookupHost: async () => ["203.0.113.10"],
  });
  assert.equal(played.stationUrl, "https://streams.example/p1");
  assert.equal(new URL(urls[0] ?? "").searchParams.get("q"), "P1");

  let queries = 0;
  const count = () => {
    queries += 1;
    return "query";
  };
  await replyTo("search for sourdough", config, 0, localEnv, modelFetch, null, {
    enabledTools: ["radio", "web-search"],
    searchQuery: count,
  });
  assert.equal(queries, 1);

  urls.length = 0;
  const model = await replyTo("turn on P1", config, 0, {
    ...localEnv,
    RADIO_DAYS_SEARCH_URL: "http://127.0.0.1:8080",
  }, async (target) => {
    urls.push(target);
    return Response.json({ choices: [{ message: { content: "OK." } }], usage: { total_tokens: 2 } });
  }, null, {
    enabledTools: ["web-search"],
    searchQuery: count,
    lookupHost: async () => ["203.0.113.10"],
  });
  assert.equal(queries, 1);
  assert.equal(model.calledModel, true);
  assert.equal(model.stationUrl, undefined);
  assert.equal(urls.some((url) => url.includes("/search")), false);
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

function modelFetch(): Promise<Response> {
  return Promise.resolve(Response.json({ choices: [{ message: { content: "OK." } }], usage: { total_tokens: 4 } }));
}
