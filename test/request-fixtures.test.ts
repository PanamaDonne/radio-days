import assert from "node:assert/strict";
import test from "node:test";

import { resolveConfig } from "../src/config.ts";
import { EN } from "../src/messages.ts";
import { replyTo } from "../src/reply.ts";
import { hearWithModel } from "../src/heard.ts";

const config = resolveConfig("default");
const searchEnv = {
  RADIO_DAYS_PROVIDER_BASE_URL: "http://127.0.0.1:11434/v1",
  RADIO_DAYS_MODEL: "local-model",
  RADIO_DAYS_API_KEY: "fake-key",
  RADIO_DAYS_SEARCH_URL: "http://127.0.0.1:8080",
  RADIO_DAYS_SEARCH_TOKEN: "search-token",
};

function heardJson(fields: Record<string, string>): string {
  return JSON.stringify({
    action: "refuse",
    title: "",
    artist: "",
    show: "",
    name: "",
    query: "",
    when: "",
    decade: "",
    year: "",
    direction: "",
    contest: "",
    edition: "",
    ...fields,
  });
}

function modelFetch(content: string): (url: string) => Promise<Response> {
  return async (url) => {
    if (url.includes("/chat/completions")) {
      return Response.json({ choices: [{ message: { content } }], usage: { total_tokens: 4 } });
    }
    throw new Error(`unexpected ${url}`);
  };
}

function ready() {
  return {
    async running() {
      return true;
    },
    async play(target: { title: string; artist: string }) {
      return { text: "", subject: target };
    },
    async reachesRadio() {
      return true;
    },
  };
}

test("an album request stays an album when the model omits empty fields", async () => {
  const album = "https://open.spotify.com/album/" + "a".repeat(22);
  const partial = '{"action":"album","artist":"Radiohead","when":"any"}';
  const urls: string[] = [];
  const heard = await replyTo("Play a Radiohead album", config, 0, searchEnv, async (url) => {
    urls.push(url);
    if (url.includes("/chat/completions")) {
      return Response.json({ choices: [{ message: { content: partial } }], usage: { total_tokens: 4 } });
    }
    return Response.json({
      results: [{ title: "OK Computer - Album by Radiohead", content: "Released in 1997.", url: album }],
    });
  }, { playback: { spotifyApp: ready() }, lookupHost: async () => ["203.0.113.10"] });
  assert.equal(heard.text.includes(EN.failed), false);
  assert.equal(heard.startedUrl, album);
  assert.equal(urls.some((url) => url.includes("/search")), true);
});

test("a non-JSON model reply is the failed line and starts nothing", async () => {
  const heard = await replyTo(
    "Play a Radiohead album",
    config,
    0,
    searchEnv,
    modelFetch("I will play it."),
    { playback: { spotifyApp: ready() }, lookupHost: async () => ["203.0.113.10"] },
  );
  assert.equal(heard.text, EN.failed);
  assert.equal(heard.startedUrl, undefined);
});

test("search HTTP 503 speaks the search-failed line and an empty 200 speaks the empty line", async () => {
  const utterance = "Can you put on Swedish radio P1?";
  const model = heardJson({ action: "station", name: "P1", query: "P1 radio" });
  const failed = await replyTo(utterance, config, 0, searchEnv, async (url) => {
    if (url.includes("/chat/completions")) return Response.json({ choices: [{ message: { content: model } }], usage: { total_tokens: 3 } });
    return new Response("no", { status: 503 });
  }, { lookupHost: async () => ["203.0.113.10"] });
  assert.equal(failed.text, EN.webSearchFailed);
  assert.equal(failed.startedUrl, undefined);

  const empty = await replyTo(utterance, config, 0, searchEnv, async (url) => {
    if (url.includes("/chat/completions")) return Response.json({ choices: [{ message: { content: model } }], usage: { total_tokens: 3 } });
    return Response.json({ results: [] });
  }, { lookupHost: async () => ["203.0.113.10"] });
  assert.equal(empty.text, EN.webSearchEmpty);
  assert.equal(empty.startedUrl, undefined);
});

test("model HTTP 500, 429, and a timeout through hearWithModel become the failed line", async () => {
  const base = {
    utterance: "Play a Radiohead album",
    config,
    usedTokens: 0,
    env: searchEnv,
  };
  for (const fetchImpl of [
    async () => new Response("no", { status: 500 }),
    async () => new Response("no", { status: 429 }),
    async () => {
      const error = new Error("The operation was aborted");
      error.name = "AbortError";
      throw error;
    },
  ]) {
    const result = await hearWithModel({ ...base, fetchImpl });
    assert.equal(result.text, EN.failed);
    assert.equal(result.heard.action, "refuse");
    assert.equal(result.calledModel, true);
    assert.equal(result.usedTokens, 0);
  }
});

test("a model failure through hearWithModel does not start playback", async () => {
  const started: string[] = [];
  const heard = await replyTo(
    "Play a Radiohead album",
    config,
    0,
    searchEnv,
    async (url) => {
      if (url.includes("/chat/completions")) return new Response("no", { status: 500 });
      started.push(url);
      return Response.json({ results: [] });
    },
    { playback: { spotifyApp: ready() }, lookupHost: async () => ["203.0.113.10"] },
  );
  assert.equal(heard.text, EN.failed);
  assert.equal(heard.startedUrl, undefined);
  assert.deepEqual(started, []);
});

test("Spotify stays quiet when the app is not running", async () => {
  const urls: string[] = [];
  const heard = await replyTo(
    "Play the best Stevie Wonder album from the 70s",
    config,
    1,
    searchEnv,
    async (url) => {
      urls.push(url);
      if (url.includes("/chat/completions")) {
        return Response.json({
          choices: [{ message: { content: heardJson({ action: "album", artist: "Stevie Wonder", when: "best", decade: "1970s" }) } }],
          usage: { total_tokens: 4 },
        });
      }
      return Response.json({ results: [{ title: "Innervisions", content: "1973.", url: "https://open.spotify.com/album/" + "a".repeat(22) }] });
    },
    { playback: { spotifyApp: { async running() { return false; } } } },
  );
  assert.equal(heard.text, EN.spotifyNotRunning);
  assert.equal(urls.some((url) => url.includes("/search")), false);
});