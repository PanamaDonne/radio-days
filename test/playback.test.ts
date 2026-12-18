import assert from "node:assert/strict";
import test from "node:test";

import { resolveConfig } from "../src/config.ts";
import { EN } from "../src/messages.ts";
import { createMusicLog, type MusicEvent } from "../src/music/log.ts";
import { playbackModules, type PlaybackModule } from "../src/playback.ts";
import { replyTo } from "./spoken.ts";
import { startStationPlayer } from "../src/station.ts";
import { spotifyAppIsRunning } from "../src/spotify-app.ts";

const config = resolveConfig("default");
const RADIO = "https://streams.example/radio";
const WHEN = new Date("2026-12-09T07:15:00.000Z");

const searchEnv = {
  RADIO_DAYS_PROVIDER_BASE_URL: "http://127.0.0.1:11434/v1",
  RADIO_DAYS_MODEL: "local-model",
  RADIO_DAYS_API_KEY: "fake-key",
  RADIO_DAYS_SEARCH_URL: "http://127.0.0.1:8080",
  RADIO_DAYS_SEARCH_TOKEN: "search-token",
};

const publicLookup = async (): Promise<readonly string[]> => ["203.0.113.10"];

test("play on Spotify uses the Spotify module and plays nothing else when the app is not running", async () => {
  const log = createMusicLog({ now: () => WHEN });
  const urls: string[] = [];
  const heard = await replyTo("play Abbey Road on Spotify", config, 2, searchEnv, async (url) => {
    urls.push(url);
    throw new Error("search-token");
  }, {
    lookupHost: publicLookup,
    musicLog: log,
    playback: { spotifyApp: { async running() { return false; } } },
  });
  assert.equal(heard.text, EN.spotifyNotRunning);
  assert.equal(heard.calledModel, false);
  assert.equal(heard.usedTokens, 2);
  assert.equal(heard.stationUrl, undefined);
  assert.deepEqual(urls, []);
  assert.deepEqual(await log.list(), []);
  assert.equal(heard.text.includes("Abbey Road"), false);
  assert.equal(heard.text.includes("search-token"), false);
});

test("a Spotify probe error is a brief line and does not include the error", async () => {
  const heard = await replyTo("play Abbey Road on Spotify", config, 0, searchEnv, async () => {
    throw new Error("no fetch");
  }, {
    playback: {
      spotifyApp: {
        async running() {
          throw new Error("osascript blew up search-token");
        },
      },
    },
  });
  assert.equal(heard.text, EN.spotifyNotRunning);
  assert.equal(heard.stationUrl, undefined);
  assert.equal(heard.text.includes("search-token"), false);
  assert.equal(heard.text.includes("osascript"), false);
});

test("a Spotify play that throws stays a fixed line", async () => {
  const heard = await replyTo("play Abbey Road on Spotify", config, 0, searchEnv, async (url) => {
    if (url.includes("/search")) {
      return Response.json({
        results: [{ title: "Abbey Road - Album by The Beatles | Spotify", content: "The album.", url: "https://open.spotify.com/album/aaaaaaaaaaaaaaaaaaaaaa" }],
      });
    }
    throw new Error("osascript blew up search-token Abbey Road");
  }, {
    playback: {
      spotifyApp: {
        async running() {
          return true;
        },
        async play() {
          throw new Error("osascript blew up search-token Abbey Road");
        },
      },
    },
  });
  assert.equal(heard.text, EN.spotifyFailed);
  assert.equal(heard.stationUrl, undefined);
  assert.equal(heard.startedUrl, undefined);
  assert.equal(heard.text.includes("search-token"), false);
  assert.equal(heard.text.includes("Abbey Road"), false);
  assert.equal(heard.text.includes("osascript"), false);
});

test("a running Spotify app that cannot play says so and does not start web radio", async () => {
  const log = createMusicLog({ now: () => WHEN });
  const urls: string[] = [];
  const heard = await replyTo("play Abbey Road on Spotify", config, 1, searchEnv, async (url) => {
    urls.push(url);
    return Response.json({ results: [{ title: "Abbey Road", content: "Album.", url: RADIO }] });
  }, {
    lookupHost: publicLookup,
    musicLog: log,
    playback: { spotifyApp: { async running() { return true; } } },
  });
  assert.equal(heard.text, EN.spotifyFailed);
  assert.equal(heard.stationUrl, undefined);
  assert.equal(heard.usedTokens, 1);
  assert.deepEqual(urls, []);
  assert.deepEqual(await log.list(), []);
  assert.equal(heard.text.includes("Abbey Road"), false);
});

test("a Spotify playback is logged and is not a web radio station", async () => {
  const log = createMusicLog({ now: () => WHEN });
  const album = "https://open.spotify.com/album/aaaaaaaaaaaaaaaaaaaaaa";
  const urls: string[] = [];
  const heard = await replyTo("play Abbey Road on Spotify", config, 0, searchEnv, async (url) => {
    urls.push(url);
    if (url.includes("/search")) {
      assert.equal(new URL(url).searchParams.get("q"), '"Abbey Road" spotify');
      return Response.json({
        results: [{ title: "Abbey Road - Album by The Beatles | Spotify", content: "The album.", url: album }],
      });
    }
    throw new Error("search-token");
  }, {
    musicLog: log,
    playback: {
      spotifyApp: {
        async running() {
          return true;
        },
        async play(target) {
          return { text: "Playing Abbey Road.", subject: { title: target.title, artist: target.artist } };
        },
        async reachesRadio() {
          return true;
        },
      },
    },
  });
  assert.equal(heard.text, "Playing Abbey Road by The Beatles.");
  assert.equal(heard.stationUrl, undefined);
  assert.equal(heard.startedUrl, album);
  assert.equal(heard.calledModel, false);
  assert.equal(urls.length, 1);
  assert.equal(urls.includes(album), false);
  assert.deepEqual(summaries(await log.list()), [
    { kind: "request", origin: "request", subject: { title: "Abbey Road", artist: "The Beatles" }, liked: false },
    { kind: "play", origin: "request", subject: { title: "Abbey Road", artist: "The Beatles" }, liked: false },
  ]);
  assert.equal(JSON.stringify(await log.list()).includes("on Spotify"), false);
  assert.equal(JSON.stringify(await log.list()).includes("search-token"), false);
});

test("play radio uses web radio and pauses Spotify", async () => {
  const log = createMusicLog({ now: () => WHEN });
  let paused = false;
  let playedSpotify = false;
  const heard = await replyTo("play radio", config, 4, searchEnv, streamFetch("radio live mp3 stream", "Radio", RADIO), {
    lookupHost: publicLookup,
    musicLog: log,
    playback: {
      spotifyApp: {
        async running() {
          return true;
        },
        async play() {
          playedSpotify = true;
          return null;
        },
        async pause() {
          paused = true;
        },
      },
    },
  });
  assert.equal(paused, true);
  assert.equal(playedSpotify, false);
  assert.equal(heard.calledModel, false);
  assert.equal(heard.usedTokens, 4);
  assert.equal(heard.stationUrl, RADIO);
  assert.equal(heard.text, "Playing Radio. The stream says Radio.");
  assert.deepEqual(summaries(await log.list()), [
    { kind: "request", origin: "request", subject: { title: "Radio", artist: "" }, liked: false },
    { kind: "play", origin: "request", subject: { title: "Radio", artist: "" }, liked: false },
  ]);
});

test("play radio on Spotify stays with Spotify", async () => {
  const urls: string[] = [];
  const heard = await replyTo("play radio on Spotify", config, 0, searchEnv, async (url) => {
    urls.push(url);
    return Response.json({ results: [{ title: "Radio", content: "Live.", url: RADIO }] });
  }, {
    lookupHost: publicLookup,
    playback: { spotifyApp: { async running() { return false; } } },
  });
  assert.equal(heard.text, EN.spotifyNotRunning);
  assert.equal(heard.stationUrl, undefined);
  assert.deepEqual(urls, []);
});

test("web radio does not take a Spotify request even when it is listed first", async () => {
  const urls: string[] = [];
  const heard = await replyTo("play Abbey Road on Spotify", config, 0, searchEnv, async (url) => {
    urls.push(url);
    return Response.json({ results: [{ title: "Abbey Road", content: "Live.", url: RADIO }] });
  }, {
    lookupHost: publicLookup,
    playback: {
      modules: [...playbackModules()].reverse(),
      spotifyApp: { async running() { return false; } },
    },
  });
  assert.equal(heard.text, EN.spotifyNotRunning);
  assert.equal(heard.stationUrl, undefined);
  assert.deepEqual(urls, []);
});

test("a module that cannot play is not replaced by the next module", async () => {
  const calls: string[] = [];
  const spotify: PlaybackModule = {
    id: "spotify",
    acceptsHeard(heard) {
      return heard.action === "album";
    },
    async play() {
      calls.push("spotify");
      return { ok: false, text: EN.spotifyNotRunning };
    },
  };
  const radio: PlaybackModule = {
    id: "web-radio",
    acceptsHeard() {
      return true;
    },
    async play() {
      calls.push("web-radio");
      return { ok: true, text: "Playing.", subject: { title: "Radio", artist: "" }, stationUrl: RADIO };
    },
  };
  const heard = await replyTo("play Abbey Road on Spotify", config, 0, searchEnv, async () => {
    throw new Error("fetch");
  }, { playback: { modules: [spotify, radio] } });
  assert.deepEqual(calls, ["spotify"]);
  assert.equal(heard.text, EN.spotifyNotRunning);
  assert.equal(heard.stationUrl, undefined);
});

test("a new module plays through the same request path and is logged", async () => {
  const log = createMusicLog({ now: () => WHEN });
  const tidal: PlaybackModule = {
    id: "tidal",
    acceptsHeard(heard) {
      return heard.action === "station" && heard.name === "Blue on Tidal";
    },
    async play() {
      return { ok: true, text: "Playing Blue.", subject: { title: "Blue", artist: "Joni Mitchell" } };
    },
  };
  const heard = await replyTo("play Blue on Tidal", config, 0, searchEnv, async () => {
    throw new Error("web radio should not be asked");
  }, {
    musicLog: log,
    playback: {
      modules: [tidal],
      spotifyApp: {
        async running() {
          throw new Error("spotify should not be asked");
        },
      },
    },
  });
  assert.equal(heard.text, "Playing Blue.");
  assert.equal(heard.stationUrl, undefined);
  assert.equal(heard.calledModel, false);
  assert.deepEqual(summaries(await log.list()), [
    { kind: "request", origin: "request", subject: { title: "Blue", artist: "Joni Mitchell" }, liked: false },
    { kind: "play", origin: "request", subject: { title: "Blue", artist: "Joni Mitchell" }, liked: false },
  ]);
  assert.equal(JSON.stringify(await log.list()).includes("on Tidal"), false);
});

test("no module means a brief refusal and no station", async () => {
  const log = createMusicLog();
  const heard = await replyTo("play radio", config, 0, searchEnv, async () => {
    throw new Error("fetch");
  }, { musicLog: log, playback: { modules: [] } });
  assert.equal(heard.text, EN.playbackFailed);
  assert.equal(heard.stationUrl, undefined);
  assert.deepEqual(await log.list(), []);
});

test("the default modules are Spotify, then web radio", () => {
  assert.deepEqual(playbackModules().map((source) => source.id), ["spotify", "web-radio"]);
});

test("a stop phrase stops web radio and Spotify and does not ask the model", async () => {
  for (const line of ["Stop the music.", "pause the radio", "Hey Jarvis, turn the music off", "stop playing"]) {
    let paused = false;
    const player = {
      kills: 0,
      kill() {
        this.kills += 1;
      },
      on() {},
    };
    assert.equal(startStationPlayer(RADIO, { PATH: "/usr/bin" }, () => player), true, line);
    let fetched = false;
    const heard = await replyTo(line, config, 4, searchEnv, async () => {
      fetched = true;
      throw new Error("search-token");
    }, {
      playback: {
        spotifyApp: {
          async running() {
            return true;
          },
          async pause() {
            paused = true;
          },
          async play() {
            throw new Error("search-token");
          },
        },
      },
    });
    assert.equal(fetched, false, line);
    assert.equal(paused, true, line);
    assert.equal(player.kills, 1, line);
    assert.equal(heard.calledModel, false, line);
    assert.equal(heard.usedTokens, 4, line);
    assert.equal(heard.text, EN.playbackStopped, line);
    assert.equal(heard.stopped, true, line);
    assert.equal(heard.stationUrl, undefined, line);
    assert.equal(heard.startedUrl, undefined, line);
    assert.equal(heard.text.includes("search-token"), false, line);
  }
});

test("stopping still confirms when Spotify is quiet or the pause fails", async () => {
  let paused = false;
  const quiet = await replyTo("Stop the music.", config, 1, searchEnv, async () => {
    throw new Error("model");
  }, {
    playback: {
      spotifyApp: {
        async running() {
          return false;
        },
        async pause() {
          paused = true;
        },
      },
    },
  });
  assert.equal(paused, false);
  assert.equal(quiet.text, EN.playbackStopped);
  assert.equal(quiet.stopped, true);
  assert.equal(quiet.calledModel, false);

  const failed = await replyTo("Stop.", config, 0, searchEnv, async () => {
    throw new Error("model");
  }, {
    playback: {
      spotifyApp: {
        async running() {
          return true;
        },
        async pause() {
          throw new Error("osascript blew up search-token");
        },
      },
    },
  });
  assert.equal(failed.text, EN.playbackStopped);
  assert.equal(failed.stopped, true);
  assert.equal(failed.text.includes("search-token"), false);
  assert.equal(failed.text.includes("osascript"), false);
});

test("don't stop the music stays a conversation", async () => {
  let paused = false;
  const heard = await replyTo("Don't stop the music.", config, 0, searchEnv, async () => {
    return Response.json({ choices: [{ message: { content: "OK." } }], usage: { total_tokens: 2 } });
  }, {
    playback: {
      spotifyApp: {
        async running() {
          return true;
        },
        async pause() {
          paused = true;
        },
      },
    },
  });
  assert.equal(paused, false);
  assert.equal(heard.calledModel, true);
  assert.equal(heard.stopped, undefined);
  assert.equal(heard.text, "OK.");
});

test("the Spotify app check asks AppleScript and hides secrets", async () => {
  const seen: { command: string; args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
  const env = {
    PATH: "/usr/bin",
    RADIO_DAYS_SEARCH_TOKEN: "search-token",
    RADIO_DAYS_API_KEY: "model-key",
  };
  const spawnImpl = (command: string, args: readonly string[], childEnv: NodeJS.ProcessEnv) => {
    seen.push({ command, args, env: childEnv });
    return Promise.resolve({ code: 0, stdout: "false\n" });
  };
  assert.equal(await spotifyAppIsRunning(env, spawnImpl), false);
  assert.equal(seen[0]?.command, "osascript");
  assert.deepEqual(seen[0]?.args, ["-e", 'application "Spotify" is running']);
  assert.equal(seen[0]?.env.RADIO_DAYS_SEARCH_TOKEN, undefined);
  assert.equal(seen[0]?.env.RADIO_DAYS_API_KEY, undefined);
  assert.equal(JSON.stringify(seen[0]?.env).includes("search-token"), false);
  assert.equal(JSON.stringify(seen[0]?.env).includes("model-key"), false);
  assert.equal(await spotifyAppIsRunning(env, async () => ({ code: 0, stdout: "true\n" })), true);
  assert.equal(await spotifyAppIsRunning(env, async () => ({ code: 1, stdout: "true\n" })), false);
  assert.equal(await spotifyAppIsRunning(env, async () => ({ code: 0, stdout: "true\nsearch-token" })), false);
  assert.equal(await spotifyAppIsRunning(env, async () => {
    throw new Error("search-token");
  }), false);
});

function summaries(events: readonly MusicEvent[]): { kind: string; origin: string; subject: MusicEvent["subject"]; liked: boolean }[] {
  return events.map((event) => ({ kind: event.kind, origin: event.origin, subject: event.subject, liked: event.liked }));
}

function streamFetch(query: string, title: string, stream: string): (url: string) => Promise<Response> {
  return async (url) => {
    if (url.includes("/search")) {
      assert.equal(new URL(url).searchParams.get("q"), query);
      return Response.json({ results: [{ title, content: "Live.", url: stream }] });
    }
    return new Response(Buffer.from([0xff, 0xfb, 0x90, 0x00]), {
      status: 200,
      headers: { "content-type": "audio/mpeg", "icy-name": title },
    });
  };
}
