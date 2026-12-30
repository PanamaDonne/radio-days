import assert from "node:assert/strict";
import test from "node:test";

import { EN } from "../src/messages.ts";
import { speechHop } from "../src/privacy-gate.ts";
import {
  KOKORO_ENGLISH_VOICE,
  KOKORO_SAMPLE_RATE_HZ,
  PIPER_ENGLISH_VOICE,
  PIPER_SWEDISH_VOICE,
  resolveSpeech,
  speakKokoro,
  type SpeechSelection,
} from "../src/speech.ts";
import { openHouseVoice } from "../src/voice-client.ts";

const SECRET = "tts-secret-value";
const SPOKEN = "MARKER-SPOKEN-LINE";

test("the default speech provider is Piper with the English voice", () => {
  const resolved = resolveSpeech({});
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;
  assert.equal(resolved.selection.engine, "piper");
  assert.equal(resolved.selection.voice, PIPER_ENGLISH_VOICE);
  assert.equal(PIPER_ENGLISH_VOICE, "en_US-lessac-medium");
  assert.equal(PIPER_SWEDISH_VOICE, "sv_SE-nst-medium");
  assert.deepEqual(resolved.selection.hop, { kind: "local-worker" });
  assert.deepEqual(speechHop(), { kind: "local-worker" });
});

test("the Swedish Piper voice stays available as the fallback", () => {
  const resolved = resolveSpeech({ RADIO_DAYS_TTS_VOICE: PIPER_SWEDISH_VOICE });
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;
  assert.equal(resolved.selection.voice, PIPER_SWEDISH_VOICE);
});

test("Kokoro is the other local voice", () => {
  const resolved = resolveSpeech({
    RADIO_DAYS_TTS: "Kokoro",
    RADIO_DAYS_TTS_BASE_URL: "http://127.0.0.1:8880/v1",
    RADIO_DAYS_TTS_VOICE: " bf_emma ",
  });
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;
  assert.equal(resolved.selection.engine, "kokoro");
  assert.equal(resolved.selection.voice, "bf_emma");
  assert.deepEqual(resolved.selection.hop, { kind: "http", url: "http://127.0.0.1:8880/v1" });

  const fallback = resolveSpeech({
    RADIO_DAYS_TTS: "kokoro",
    RADIO_DAYS_TTS_BASE_URL: "http://127.0.0.1:8880/v1",
  });
  assert.equal(fallback.ok, true);
  if (!fallback.ok) return;
  assert.equal(fallback.selection.voice, KOKORO_ENGLISH_VOICE);
  assert.equal(KOKORO_ENGLISH_VOICE, "af_heart");
});

test("a speech provider other than Piper or Kokoro is refused and not echoed", () => {
  for (const engine of ["cartesia", "soniox", `https://speech.example/?key=${SECRET}`]) {
    const resolved = resolveSpeech({ RADIO_DAYS_TTS: engine });
    assert.equal(resolved.ok, false, engine);
    if (resolved.ok) continue;
    assert.equal(resolved.text, EN.speechRemote, engine);
    assert.equal(resolved.text.includes(SECRET), false, engine);
    assert.equal(resolved.text.includes("cartesia"), false, engine);
    assert.equal(resolved.text.includes("soniox"), false, engine);
  }
});

test("a public speech address is refused for Piper and for Kokoro", () => {
  for (const baseUrl of ["https://speech.example/v1", "http://8.8.8.8:8880/v1", "http://1.1.1.1/v1"]) {
    for (const engine of ["piper", "kokoro"]) {
      const resolved = resolveSpeech({ RADIO_DAYS_TTS: engine, RADIO_DAYS_TTS_BASE_URL: baseUrl });
      assert.equal(resolved.ok, false, `${engine} ${baseUrl}`);
      if (resolved.ok) continue;
      assert.equal(resolved.text, EN.speechRemote);
      assert.equal(resolved.text.includes(baseUrl), false);
    }
  }
});

test("Kokoro without a local address is not selected, and an unknown Piper voice is refused", () => {
  const missing = resolveSpeech({ RADIO_DAYS_TTS: "kokoro" });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.text, EN.speechMissing);

  for (const voice of ["jf_alpha", "ef_dora", "en_US-amy-medium", "en_GB-alan-medium", "../en_US-lessac-medium"]) {
    const resolved = resolveSpeech({
      RADIO_DAYS_TTS: voice.startsWith("en_") || voice.startsWith(".") ? "piper" : "kokoro",
      RADIO_DAYS_TTS_VOICE: voice,
      RADIO_DAYS_TTS_BASE_URL: "http://127.0.0.1:8880/v1",
    });
    assert.equal(resolved.ok, false, voice);
    if (!resolved.ok) assert.equal(resolved.text, EN.voiceMissing, voice);
  }
});

test("the house server speaks with Piper and does not call out", async () => {
  let fetched = false;
  const worker = readyWorker();
  let overlay: NodeJS.ProcessEnv = {};
  const opened = await openHouseVoice(
    { RADIO_DAYS_TTS_BASE_URL: "http://127.0.0.1:8880/v1" },
    {
      spawnVoice: (next) => {
        overlay = next;
        return worker;
      },
      fetchImpl: async () => {
        fetched = true;
        return new Response("no");
      },
    },
  );

  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  const audio = await opened.voice.speak("Hej från Piper");
  assert.equal(fetched, false);
  assert.equal(overlay.RADIO_DAYS_TTS, "piper");
  assert.equal(overlay.RADIO_DAYS_TTS_VOICE, PIPER_ENGLISH_VOICE);
  assert.equal(overlay.RADIO_DAYS_TTS_BASE_URL, undefined);
  assert.equal(worker.written.some((line) => line.includes('"op":"speak"') && line.includes('"language":"en"')), true);
  assert.equal(audio.sampleRateHz, 22_050);
  opened.voice.stop();
});

test("Piper speaks Swedish after speech recognition hears Swedish", async () => {
  const worker = languageWorker("sv");
  const opened = await openHouseVoice(
    {},
    {
      spawnVoice: () => worker,
    },
  );
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  const heard = await opened.voice.transcribe(Buffer.from([0, 1]));
  assert.equal(heard, "Vad är klockan?");
  await opened.voice.speak("Klockan är tre.");
  assert.equal(
    worker.written.some((line) => line.includes('"op":"speak"') && line.includes('"language":"sv"')),
    true,
  );
  opened.voice.stop();
});

test("Kokoro speech is sent only to the pinned local server", async () => {
  let target = "";
  let authorization: string | null = null;
  let redirect: RequestRedirect | undefined;
  let body = "";
  const worker = readyWorker();
  const opened = await openHouseVoice(
    {
      RADIO_DAYS_TTS: "kokoro",
      RADIO_DAYS_TTS_BASE_URL: "http://radio-days.local:8880/v1",
      RADIO_DAYS_TTS_API_KEY: ` ${SECRET} `,
      RADIO_DAYS_TTS_VOICE: "af_heart",
    },
    {
      spawnVoice: () => worker,
      lookupHost: async () => ["::1"],
      fetchImpl: async (url, init) => {
        target = url;
        const headers = new Headers(init?.headers);
        authorization = headers.get("authorization");
        redirect = init?.redirect;
        body = String(init?.body);
        return new Response(Buffer.from([1, 2, 3, 4]));
      },
    },
  );

  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  const audio = await opened.voice.speak(SPOKEN);
  assert.equal(new URL(target).hostname, "[::1]");
  assert.equal(new URL(target).port, "8880");
  assert.equal(new URL(target).pathname, "/v1/audio/speech");
  assert.equal(authorization, `Bearer ${SECRET}`);
  assert.equal(redirect, "manual");
  assert.match(body, /af_heart/);
  assert.match(body, new RegExp(SPOKEN));
  assert.equal(body.includes(SECRET), false);
  assert.equal(worker.written.some((line) => line.includes('"op":"speak"')), false);
  assert.equal(audio.sampleRateHz, KOKORO_SAMPLE_RATE_HZ);
  assert.deepEqual(audio.pcm, Buffer.from([1, 2, 3, 4]));
});

test("Kokoro does not call a name that resolves outside the house", async () => {
  for (const addresses of [["8.8.8.8"], ["192.168.1.20", "1.1.1.1"], []]) {
    let fetched = false;
    const result = await speakKokoro({
      selection: kokoro("http://localhost:8880/v1"),
      text: SPOKEN,
      apiKey: SECRET,
      lookupHost: async () => {
        if (addresses.length === 0) throw new Error("dns failed");
        return addresses;
      },
      fetchImpl: async () => {
        fetched = true;
        return new Response(Buffer.from([1, 2]));
      },
    });
    assert.equal(fetched, false, addresses.join(","));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.text, EN.speechRemote);
      assert.equal(result.text.includes(SECRET), false);
      assert.equal(result.text.includes(SPOKEN), false);
    }
  }
});

test("a cloud Kokoro address is not called even when the selection is forced", async () => {
  let fetched = false;
  const result = await speakKokoro({
    selection: kokoro("https://speech.example/v1"),
    text: SPOKEN,
    apiKey: SECRET,
    fetchImpl: async () => {
      fetched = true;
      return new Response(`BODYMARKER ${SECRET} ${SPOKEN}`, { status: 200 });
    },
  });
  assert.equal(fetched, false);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.text, EN.speechRemote);
});

test("a Kokoro redirect or a public final address is not followed", async () => {
  const seen: string[] = [];
  const redirected = await speakKokoro({
    selection: kokoro("http://127.0.0.1:8880/v1"),
    text: SPOKEN,
    apiKey: "",
    fetchImpl: async (url) => {
      seen.push(url);
      return new Response(null, { status: 302, headers: { location: "https://speech.example/v1/audio/speech" } });
    },
  });
  assert.deepEqual(seen, ["http://127.0.0.1:8880/v1/audio/speech"]);
  assert.equal(redirected.ok, false);

  const relocated = await speakKokoro({
    selection: kokoro("http://127.0.0.1:8880/v1"),
    text: SPOKEN,
    apiKey: "",
    fetchImpl: async () => {
      const response = new Response(Buffer.from([1, 2]));
      Object.defineProperty(response, "url", { value: "https://speech.example/v1/audio/speech" });
      return response;
    },
  });
  assert.equal(relocated.ok, false);
  if (!relocated.ok) assert.equal(relocated.text, EN.speechRemote);
});

test("a speech key on the home LAN is sent only over https", async () => {
  let called = false;
  const clear = await speakKokoro({
    selection: kokoro("http://192.168.1.20:8880/v1"),
    text: SPOKEN,
    apiKey: ` ${SECRET} `,
    fetchImpl: async () => {
      called = true;
      return new Response(Buffer.from([1, 2]));
    },
  });
  assert.equal(called, false);
  assert.equal(clear.ok, false);
  if (!clear.ok) {
    assert.equal(clear.text, EN.keyOnLan);
    assert.equal(clear.text.includes(SECRET), false);
  }

  let authorization: string | null = null;
  const secure = await speakKokoro({
    selection: kokoro("https://192.168.1.20:8880/v1"),
    text: SPOKEN,
    apiKey: SECRET,
    fetchImpl: async (_url, init) => {
      authorization = new Headers(init?.headers).get("authorization");
      return new Response(Buffer.from([1, 2]));
    },
  });
  assert.equal(secure.ok, true);
  assert.equal(authorization, `Bearer ${SECRET}`);
});

test("Kokoro failures keep the provider id and status and drop the body, key, and spoken text", async () => {
  await assert.rejects(
    () =>
      speakKokoro({
        selection: kokoro("http://127.0.0.1:8880/v1"),
        text: SPOKEN,
        apiKey: ` ${SECRET} `,
        fetchImpl: async () => new Response(`BODYMARKER ${SECRET} ${SPOKEN}`, { status: 502 }),
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /kokoro/);
      assert.match(error.message, /502/);
      assert.equal(error.message.includes("BODYMARKER"), false);
      assert.equal(error.message.includes(SECRET), false);
      assert.equal(error.message.includes(SPOKEN), false);
      assert.equal((error.stack ?? "").includes(SECRET), false);
      assert.equal((error.stack ?? "").includes(SPOKEN), false);
      return true;
    },
  );
});

test("the house server does not start a voice process for a refused provider", async () => {
  let spawned = false;
  const opened = await openHouseVoice(
    { RADIO_DAYS_TTS: "cartesia", RADIO_DAYS_TTS_API_KEY: SECRET },
    {
      spawnVoice: () => {
        spawned = true;
        return readyWorker();
      },
    },
  );
  assert.equal(spawned, false);
  assert.equal(opened.ok, false);
  if (!opened.ok) {
    assert.equal(opened.text, EN.speechRemote);
    assert.equal(opened.text.includes(SECRET), false);
  }
});

function kokoro(url: string): SpeechSelection {
  return { engine: "kokoro", voice: KOKORO_ENGLISH_VOICE, hop: { kind: "http", url } };
}

function readyWorker() {
  return languageWorker("en");
}

function languageWorker(language: "en" | "sv") {
  const written: string[] = [];
  const pending: string[] = ['{"op":"ready"}'];
  const waiters: Array<(line: string) => void> = [];
  const lines = {
    push(line: string) {
      const waiter = waiters.shift();
      if (waiter !== undefined) waiter(line);
      else pending.push(line);
    },
    next(): Promise<string> {
      const existing = pending.shift();
      if (existing !== undefined) return Promise.resolve(existing);
      return new Promise((resolve) => {
        waiters.push(resolve);
      });
    },
  };
  const child = {
    stdin: {
      write(chunk: string) {
        written.push(chunk);
        const request = JSON.parse(chunk) as { op?: string };
        if (request.op === "transcribe") {
          lines.push(
            JSON.stringify({
              op: "transcript",
              text: language === "sv" ? "Vad är klockan?" : "What time is it?",
              language,
            }),
          );
          return;
        }
        lines.push(
          JSON.stringify({
            op: "audio",
            pcmBase64: Buffer.from("pcm-bytes").toString("base64"),
            sampleRateHz: 22_050,
          }),
        );
      },
    },
    on() {
      return undefined;
    },
    kill() {
      return undefined;
    },
  };
  return { child, lines, written };
}
