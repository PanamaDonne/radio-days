import assert from "node:assert/strict";
import test from "node:test";

import { resolveConfig } from "../src/config.ts";
import { hearWithModel, parseHeard, type Heard } from "../src/heard.ts";
import { EN } from "../src/messages.ts";
import { gradeQualityCase, qualityCase } from "../src/quality-eval.ts";
import { localSpotifyApp, type SpotifySpawn } from "../src/spotify-app.ts";
import { calendarDayStamp, chooseEpisode } from "../src/spotify-link.ts";
import { replyTo } from "./spoken.ts";

const config = resolveConfig("default");
const searchEnv = {
  RADIO_DAYS_PROVIDER_BASE_URL: "http://127.0.0.1:11434/v1",
  RADIO_DAYS_MODEL: "local-model",
  RADIO_DAYS_API_KEY: "fake-key",
  RADIO_DAYS_SEARCH_URL: "http://127.0.0.1:8080",
  RADIO_DAYS_SEARCH_TOKEN: "search-token",
};

function ready(subject?: (title: string, artist: string) => { title: string; artist: string }) {
  return {
    async running() {
      return true;
    },
    async play(target: { title: string; artist: string }) {
      const named = subject === undefined ? target : subject(target.title, target.artist);
      return { text: "", subject: named };
    },
    async reachesRadio() {
      return true;
    },
  };
}

function searchFetch(reply: (query: string) => { title: string; content: string; url: string }[]): (url: string) => Promise<Response> {
  return async (url) => {
    if (!url.includes("/search")) throw new Error("opened");
    const query = new URL(url).searchParams.get("q") ?? "";
    return Response.json({ results: reply(query) });
  };
}

const blank = (action: Heard["action"]): Heard => ({
  action,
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
});

test("structured output is accepted only when every field is a string", () => {
  const heard = blank("album");
  heard.title = "Grace";
  assert.deepEqual(parseHeard(JSON.stringify(heard))?.title, "Grace");
  assert.equal(parseHeard("```json\n" + JSON.stringify(heard) + "\n```")?.action, "album");
  assert.equal(parseHeard("{"), null);
  assert.equal(parseHeard(JSON.stringify({ ...heard, extra: "no" })), null);
  assert.equal(parseHeard(JSON.stringify({ action: "album" })), null);
});

test("the intent call uses temperature 0", async () => {
  let body = "";
  const model = blank("album");
  model.title = "Grace";
  const result = await hearWithModel({
    utterance: "Play the album Grace",
    config,
    usedTokens: 0,
    env: searchEnv,
    fetchImpl: async (_url, init) => {
      body = String(init?.body);
      return Response.json({ choices: [{ message: { content: JSON.stringify(model) } }], usage: { total_tokens: 8 } });
    },
  });
  assert.match(body, /"temperature":0/);
  assert.equal(body.includes("tools"), false);
  assert.equal(result.calledModel, true);
  assert.equal(result.heard.title, "Grace");
  const broken = await hearWithModel({
    utterance: "Play the album Grace",
    config,
    usedTokens: 0,
    env: searchEnv,
    fetchImpl: async () => Response.json({ choices: [{ message: { content: "I will play it." } }], usage: { total_tokens: 3 } }),
  });
  assert.equal(broken.text, EN.failed);
  assert.equal(broken.heard.action, "refuse");
});

test("the latest album is not an album titled Latest, including a misspoken request", async () => {
  const latest = "https://open.spotify.com/album/" + "a".repeat(22);
  const older = "https://open.spotify.com/album/" + "b".repeat(22);
  const newest = "https://open.spotify.com/album/" + "c".repeat(22);
  const deluxe = "https://open.spotify.com/album/" + "d".repeat(22);
  const hits = [
    { title: "Latest - Album by The Fall", content: "Released in 2026.", url: latest },
    { title: "Hex Enduction Hour - Album by The Fall", content: "Released in 2019.", url: older },
    { title: "The Real New One - Album by The Fall", content: "Released in 2024.", url: newest },
    { title: "The Real New One (Deluxe) - Album by The Fall", content: "Released in 2025.", url: deluxe },
  ];
  for (const utterance of ["Please play the latest album from The Fall", "Please play the lastest album form The Fall"]) {
    const queries: string[] = [];
    const heard = await replyTo(utterance, config, 0, searchEnv, searchFetch((query) => {
      queries.push(query);
      return hits;
    }), { playback: { spotifyApp: ready() } });
    assert.equal(queries[0], '"The Fall" album spotify', utterance);
    assert.equal(queries[0]?.includes("latest"), false, utterance);
    assert.equal(heard.startedUrl, newest, utterance);
    assert.equal(heard.text.includes("Latest"), false, utterance);
    const again = await replyTo(utterance, config, 0, searchEnv, searchFetch(() => hits), { playback: { spotifyApp: ready() } });
    assert.equal(again.startedUrl, heard.startedUrl);
    assert.equal(again.text, heard.text);
  }
});

test("an album by the named artist plays, and a leading the is not the search", async () => {
  const album = "https://open.spotify.com/album/" + "e".repeat(22);
  const queries: string[] = [];
  const any = await replyTo("Play a Radiohead album", config, 0, searchEnv, searchFetch((query) => {
    queries.push(query);
    return [{ title: "OK Computer - Album by Radiohead", content: "Released in 1997.", url: album }];
  }), { playback: { spotifyApp: ready() } });
  assert.equal(queries[0], '"Radiohead" album spotify');
  assert.equal(any.startedUrl, album);
  assert.equal(any.text, "Playing OK Computer by Radiohead.");

  const grace = "https://open.spotify.com/album/" + "f".repeat(22);
  const graceQueries: string[] = [];
  const named = await replyTo("Play the album Grace", config, 0, searchEnv, searchFetch((query) => {
    graceQueries.push(query);
    return [{ title: "Grace - Album by Jeff Buckley", content: "Released in 1994.", url: grace }];
  }), { playback: { spotifyApp: ready() } });
  assert.equal(graceQueries[0], '"Grace" album spotify');
  assert.equal(graceQueries[0], '"Grace" album spotify');
  assert.notEqual(graceQueries[0], "the");
  assert.equal(named.startedUrl, grace);

  const show = "https://open.spotify.com/episode/" + "1".repeat(22);
  const showQueries: string[] = [];
  const podcast = await replyTo("Play the podcast Sommar i P1", config, 0, searchEnv, searchFetch((query) => {
    showQueries.push(query);
    return [{ title: "Summer talk - episode by Sommar i P1", content: "Sommar i P1. 16 August 2026.", url: show }];
  }), { playback: { spotifyApp: ready() } });
  assert.equal(showQueries[0], '"Sommar i P1" episode spotify');
  assert.notEqual(showQueries[0], "the");
  assert.equal(podcast.startedUrl, show);
});

test("a Swedish month names the later episode", () => {
  const earlier = "https://open.spotify.com/episode/" + "2".repeat(22);
  const later = "https://open.spotify.com/episode/" + "3".repeat(22);
  assert.equal(calendarDayStamp("15 oktober 2026") > calendarDayStamp("2 januari 2026"), true);
  const chosen = chooseEpisode(
    [
      { title: "Older - episode by Sommar i P1", content: "Sommar i P1. 2 januari 2026.", url: earlier },
      { title: "Newer - episode by Sommar i P1", content: "Sommar i P1. 15 oktober 2026.", url: later },
    ],
    "Sommar i P1",
    "Play the latest episode",
    { latest: true, trailer: false },
  );
  assert.equal(chosen?.url, later);
  const grade = gradeQualityCase(
    qualityCase("sommar-show"),
    {
      answer: "Playing Newer by Sommar i P1.",
      latencyMs: 1,
      startedUrl: later,
      stopped: false,
      searchQueries: ['"Sommar i P1" episode spotify'],
      searchHits: [
        { title: "Older - episode by Sommar i P1", content: "Sommar i P1. 2 januari 2026.", url: earlier },
        { title: "Newer - episode by Sommar i P1", content: "Sommar i P1. 15 oktober 2026.", url: later },
      ],
      fetchedUrls: [],
    },
    [],
  );
  assert.equal(grade.playbackCorrect, true);
});

test("a remastered name confirms the album that was asked for", async () => {
  const id = "a".repeat(22);
  const spawnImpl: SpotifySpawn = async (_command, args) => {
    if (args.includes("on run argv")) return { code: 0, stdout: "" };
    return { code: 0, stdout: `playing\u001fCome Together\u001fAbbey Road (Remastered)\u001fThe Beatles\u001fspotify:track:${"b".repeat(22)}` };
  };
  const app = localSpotifyApp({ PATH: "/usr/bin" }, spawnImpl);
  const played = await app.play?.({ uri: `spotify:album:${id}`, title: "Abbey Road", artist: "The Beatles" });
  assert.equal(played?.subject.title, "Abbey Road (Remastered)");
  assert.equal(played?.subject.artist, "The Beatles");
});
