import assert from "node:assert/strict";
import test from "node:test";

import { botCompleter } from "../src/bot-reply.ts";
import { readCallbackReply, startCallbackServer } from "../src/callback-server.ts";
import { acceptHouseSession } from "../src/house-server.ts";
import { EN } from "../src/messages.ts";
import { PendingReplies } from "../src/pending-replies.ts";
import {
  localSpotify,
  normalizeSpotifyUri,
  readSpotifyAction,
  spotifyPlayCommand,
  type SpotifyControl,
  type SpotifySpawn,
} from "../src/spotify.ts";

const SECRET = "callback-secret";
const ARTIST_URI = "spotify:artist:0LcJLqbBmaGUft1e9Mm8HV";
const ARTIST_URL = "https://open.spotify.com/artist/0LcJLqbBmaGUft1e9Mm8HV";

function tone(): Buffer {
  const pcm = Buffer.alloc(16_000 * 2 * 2);
  for (let index = 0; index < pcm.length; index += 2) pcm.writeInt16LE(8_000, index);
  return pcm;
}

async function postCallback(
  url: string,
  body: unknown,
  secret: string,
): Promise<{ status: number; body: string }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.text() };
}

function mockSpotify(playResult: "playing" | "missing" | "failed" = "playing"): SpotifyControl & {
  plays: string[];
  stops: number;
} {
  const plays: string[] = [];
  const state = { stops: 0 };
  return {
    plays,
    get stops() {
      return state.stops;
    },
    async play(uri: string) {
      plays.push(uri);
      return playResult;
    },
    async stop() {
      state.stops += 1;
    },
  };
}

test("only allowlisted Spotify actions with a strict URI are accepted", () => {
  assert.deepEqual(readSpotifyAction({ action: { type: "spotify_play", uri: ARTIST_URI } }), {
    type: "spotify_play",
    uri: ARTIST_URI,
  });
  assert.deepEqual(readSpotifyAction({ action: { type: "spotify_play", uri: ARTIST_URL } }), {
    type: "spotify_play",
    uri: ARTIST_URI,
  });
  assert.deepEqual(readSpotifyAction({ action: { type: "spotify_stop" } }), { type: "spotify_stop" });
  assert.deepEqual(readSpotifyAction({ action: { type: "spotify_pause" } }), { type: "spotify_pause" });
  assert.equal(readSpotifyAction({ action: { type: "spotify_play", query: "Kent" } }), null);
  assert.equal(readSpotifyAction({ action: { type: "spotify_play" } }), null);
  assert.equal(readSpotifyAction({ action: { type: "shell", uri: ARTIST_URI } }), null);
  assert.equal(readSpotifyAction({ text: "Hej." }), null);
  assert.equal(normalizeSpotifyUri("spotify:search:Kent"), null);
  assert.equal(normalizeSpotifyUri("spotify:episode:0LcJLqbBmaGUft1e9Mm8HV"), null);
  assert.equal(normalizeSpotifyUri("https://evil.example/artist/0LcJLqbBmaGUft1e9Mm8HV"), null);
  assert.equal(normalizeSpotifyUri("http://open.spotify.com/artist/0LcJLqbBmaGUft1e9Mm8HV"), null);
  assert.equal(
    normalizeSpotifyUri("https://open.spotify.com/intl-sv/artist/0LcJLqbBmaGUft1e9Mm8HV?si=abc"),
    ARTIST_URI,
  );
});

test("a play URI is an osascript argument and never part of the script", () => {
  const injected = 'spotify:artist:0LcJLqbBmaGUft1e9Mm8HV" & do shell script "id';
  assert.equal(spotifyPlayCommand(injected), null);
  const launch = spotifyPlayCommand(ARTIST_URL);
  assert.ok(launch);
  assert.equal(launch.command, "osascript");
  assert.equal(launch.args.at(-1), ARTIST_URI);
  for (const arg of launch.args.slice(0, -1)) {
    assert.equal(arg.includes(ARTIST_URI), false);
    assert.equal(arg.includes("do shell script"), false);
    assert.equal(arg.includes("spotify:search:"), false);
  }
});

test("local Spotify spawn gets an env without secrets and reports a miss", async () => {
  const seen: { command: string; args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
  const spawnImpl: SpotifySpawn = async (command, args, env) => {
    seen.push({ command, args, env });
    if (args.some((part) => part.includes("player state"))) return { code: 0, stdout: "paused\n" };
    return { code: 0, stdout: "" };
  };
  const spotify = localSpotify(
    {
      RADIO_DAYS_CALLBACK_SECRET: "callback-secret",
      RADIO_DAYS_WEBHOOK_SECRET: "webhook-secret",
      PATH: "/usr/bin",
    },
    spawnImpl,
  );
  assert.equal(await spotify.play(ARTIST_URI), "missing");
  assert.equal(seen[0]?.command, "osascript");
  assert.equal(seen[0]?.env.RADIO_DAYS_CALLBACK_SECRET, undefined);
  assert.equal(seen[0]?.env.RADIO_DAYS_WEBHOOK_SECRET, undefined);
  assert.equal(seen[0]?.args.at(-1), ARTIST_URI);
});

test("a verified play callback starts Spotify and speaks the reply", async () => {
  const pending = new PendingReplies();
  const spoken: string[] = [];
  const spotify = mockSpotify("playing");
  const server = await startCallbackServer({
    host: "127.0.0.1",
    port: 0,
    secret: SECRET,
    callbackUrl: "https://radio.example/callback",
    pending,
  });
  try {
    const complete = botCompleter({
      env: {
        RADIO_DAYS_WEBHOOK_URL: "https://webhook.example/hook",
        RADIO_DAYS_WEBHOOK_SECRET: "webhook-secret",
        RADIO_DAYS_CALLBACK_URL: "https://radio.example/callback",
        RADIO_DAYS_CALLBACK_SECRET: SECRET,
        RADIO_DAYS_WEBHOOK_TIMEOUT_MS: "5000",
      },
      pending,
      tokenCap: 4_000,
      createId: () => "req-play",
      spotify,
      fetchImpl: async () => {
        const accepted = await postCallback(
          server.url,
          {
            request_id: "req-play",
            text: "Spelar Kent.",
            action: { type: "spotify_play", uri: ARTIST_URL },
          },
          SECRET,
        );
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
      transcribe: async () => "spela Kent",
      complete,
      speak: async (text) => {
        spoken.push(text);
        return { pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 };
      },
      pauseMusic: () => spotify.stop(),
    });
    assert.deepEqual(spotify.plays, [ARTIST_URI]);
    assert.deepEqual(spoken, ["Spelar Kent."]);
  } finally {
    await server.close();
  }
});

test("a missing Spotify hit is spoken in Swedish", async () => {
  const pending = new PendingReplies();
  const spoken: string[] = [];
  const spotify = mockSpotify("missing");
  const server = await startCallbackServer({
    host: "127.0.0.1",
    port: 0,
    secret: SECRET,
    callbackUrl: "https://radio.example/callback",
    pending,
  });
  try {
    const complete = botCompleter({
      env: {
        RADIO_DAYS_WEBHOOK_URL: "https://webhook.example/hook",
        RADIO_DAYS_WEBHOOK_SECRET: "webhook-secret",
        RADIO_DAYS_CALLBACK_URL: "https://radio.example/callback",
        RADIO_DAYS_CALLBACK_SECRET: SECRET,
        RADIO_DAYS_WEBHOOK_TIMEOUT_MS: "5000",
      },
      pending,
      tokenCap: 4_000,
      createId: () => "req-miss",
      spotify,
      fetchImpl: async () => {
        await postCallback(
          server.url,
          {
            request_id: "req-miss",
            text: "Spelar något.",
            action: { type: "spotify_play", uri: ARTIST_URI },
          },
          SECRET,
        );
        return new Response(null, { status: 202 });
      },
    });
    await acceptHouseSession({
      messages: (async function* frames() {
        yield JSON.stringify({ type: "audio", pcmBase64: tone().toString("base64") });
        yield JSON.stringify({ type: "end" });
      })(),
      send: () => undefined,
      transcribe: async () => "spela xyzzyqq",
      complete,
      speak: async (text) => {
        spoken.push(text);
        return { pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 };
      },
    });
    assert.deepEqual(spoken, [EN.spotifyMissing]);
  } finally {
    await server.close();
  }
});

test("an unknown callback action is ignored and only the text is spoken", async () => {
  const pending = new PendingReplies();
  const spoken: string[] = [];
  const spotify = mockSpotify("playing");
  const reply = readCallbackReply({
    request_id: "req-ignore",
    text: "Jag kan inte göra det.",
    action: { type: "spotify_play", query: "Kent" },
  });
  assert.deepEqual(reply, { requestId: "req-ignore", text: "Jag kan inte göra det.", action: null });
  const server = await startCallbackServer({
    host: "127.0.0.1",
    port: 0,
    secret: SECRET,
    callbackUrl: "https://radio.example/callback",
    pending,
  });
  try {
    const complete = botCompleter({
      env: {
        RADIO_DAYS_WEBHOOK_URL: "https://webhook.example/hook",
        RADIO_DAYS_WEBHOOK_SECRET: "webhook-secret",
        RADIO_DAYS_CALLBACK_URL: "https://radio.example/callback",
        RADIO_DAYS_CALLBACK_SECRET: SECRET,
        RADIO_DAYS_WEBHOOK_TIMEOUT_MS: "5000",
      },
      pending,
      tokenCap: 4_000,
      createId: () => "req-ignore",
      spotify,
      fetchImpl: async () => {
        const accepted = await postCallback(
          server.url,
          {
            request_id: "req-ignore",
            text: "Jag kan inte göra det.",
            action: { type: "spotify_play", query: "Kent" },
          },
          SECRET,
        );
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
      transcribe: async () => "spela Kent",
      complete,
      speak: async (text) => {
        spoken.push(text);
        return { pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 };
      },
    });
    assert.deepEqual(spotify.plays, []);
    assert.equal(spotify.stops, 0);
    assert.deepEqual(spoken, ["Jag kan inte göra det."]);
  } finally {
    await server.close();
  }
});

test("a listen start pauses Spotify and a pause action pauses it by voice", async () => {
  const pending = new PendingReplies();
  const spoken: string[] = [];
  const spotify = mockSpotify("playing");
  const server = await startCallbackServer({
    host: "127.0.0.1",
    port: 0,
    secret: SECRET,
    callbackUrl: "https://radio.example/callback",
    pending,
  });
  try {
    const complete = botCompleter({
      env: {
        RADIO_DAYS_WEBHOOK_URL: "https://webhook.example/hook",
        RADIO_DAYS_WEBHOOK_SECRET: "webhook-secret",
        RADIO_DAYS_CALLBACK_URL: "https://radio.example/callback",
        RADIO_DAYS_CALLBACK_SECRET: SECRET,
        RADIO_DAYS_WEBHOOK_TIMEOUT_MS: "5000",
      },
      pending,
      tokenCap: 4_000,
      createId: () => "req-stop",
      spotify,
      fetchImpl: async () => {
        const accepted = await postCallback(
          server.url,
          { request_id: "req-stop", text: "Pausar.", action: { type: "spotify_pause" } },
          SECRET,
        );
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
      transcribe: async () => "pausa musiken",
      complete,
      speak: async (text) => {
        spoken.push(text);
        return { pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 };
      },
      pauseMusic: () => spotify.stop(),
    });
    assert.equal(spotify.stops >= 2, true);
    assert.deepEqual(spoken, ["Pausar."]);
  } finally {
    await server.close();
  }
});
