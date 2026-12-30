import assert from "node:assert/strict";
import test from "node:test";

import { BYTES_PER_SECOND, END_QUIET_BYTES, LISTEN_TIMEOUT_MS } from "../src/listen.ts";
import {
  lampBrightness,
  lampDuty,
  LAMP_SAMPLE_MS,
  type RadioLampState,
} from "../src/radio-lamp.ts";
import { StandaloneRadio, type RadioCloud, type RadioMic, type RadioWifi } from "../src/standalone-radio.ts";
import { MemoryRadioStore } from "../src/radio-store.ts";
import { nextReconnectDelayMs } from "../src/radio-wifi.ts";
import { UPLOAD_CONTENT_TYPE, uploadUtterance } from "../src/radio-upload.ts";

const TOKEN = "device-token-fake";
const ENDPOINT = "https://example.supabase.co/functions/v1/radio-audio";
const WIFI = { ssid: "HomeNet", password: "wifi-secret-fake" };

function tone(bytes: number): Buffer {
  const pcm = Buffer.alloc(bytes);
  for (let index = 0; index < pcm.length; index += 2) pcm.writeInt16LE(8_000, index);
  return pcm;
}

function silence(bytes: number): Buffer {
  return Buffer.alloc(bytes);
}

class FakeWifi implements RadioWifi {
  connected = false;
  attempts: Array<{ ssid: string; password: string }> = [];
  failConnect = false;

  async connect(ssid: string, password: string): Promise<boolean> {
    this.attempts.push({ ssid, password });
    if (this.failConnect) {
      this.connected = false;
      return false;
    }
    this.connected = true;
    return true;
  }

  isConnected(): boolean {
    return this.connected;
  }

  drop(): void {
    this.connected = false;
  }
}

class FakeMic implements RadioMic {
  open = false;
  starts = 0;
  stops = 0;

  start(): void {
    this.open = true;
    this.starts += 1;
  }

  stop(): void {
    this.open = false;
    this.stops += 1;
  }
}

class FakeCloud implements RadioCloud {
  uploads: Array<{ endpoint: string; token: string; audio: Buffer }> = [];
  fail: "timeout" | "4xx" | "5xx" | null = null;

  async upload(input: { endpoint: string; token: string; audio: Buffer }): Promise<void> {
    if (this.fail === "timeout") throw new Error("timeout");
    if (this.fail === "4xx") throw new Error("http 401");
    if (this.fail === "5xx") throw new Error("http 503");
    this.uploads.push({ endpoint: input.endpoint, token: input.token, audio: Buffer.from(input.audio) });
  }
}

function makeRadio(store = new MemoryRadioStore()) {
  const wifi = new FakeWifi();
  const mic = new FakeMic();
  const cloud = new FakeCloud();
  const radio = new StandaloneRadio({ store, wifi, mic, cloud });
  return { store, wifi, mic, cloud, radio };
}

async function bootOnline(radio: StandaloneRadio, store: MemoryRadioStore, wifi: FakeWifi): Promise<void> {
  store.saveWifi(WIFI);
  store.saveCloud({ endpoint: ENDPOINT, token: TOKEN });
  await radio.start(0);
  assert.equal(wifi.connected, true);
}

test("saved Wi-Fi credentials reconnect after a restart", async () => {
  const store = new MemoryRadioStore();
  const first = makeRadio(store);
  first.radio.saveWifi(WIFI.ssid, WIFI.password);
  await first.radio.start(0);
  assert.deepEqual(first.wifi.attempts, [WIFI]);

  const restarted = makeRadio(store);
  await restarted.radio.start(0);
  assert.deepEqual(restarted.wifi.attempts, [WIFI]);
  assert.equal(restarted.radio.lamp, "idle");
});

test("a listen press starts the microphone and uploads audio with no wake word", async () => {
  const { store, wifi, mic, cloud, radio } = makeRadio();
  await bootOnline(radio, store, wifi);

  radio.feedAudio(tone(BYTES_PER_SECOND), 100);
  assert.equal(mic.starts, 0);
  assert.equal(cloud.uploads.length, 0);

  radio.pressListen(200);
  assert.equal(mic.open, true);
  assert.equal(radio.lamp, "listening");

  radio.feedAudio(tone(BYTES_PER_SECOND + 2), 400);
  radio.feedAudio(silence(END_QUIET_BYTES), 1_400);
  await radio.flush();

  assert.equal(mic.open, false);
  assert.equal(cloud.uploads.length, 1);
  assert.equal(cloud.uploads[0]?.endpoint, ENDPOINT);
  assert.equal(cloud.uploads[0]?.token, TOKEN);
  assert.ok((cloud.uploads[0]?.audio.length ?? 0) > BYTES_PER_SECOND);
});

test("the microphone closes when the user has finished speaking", async () => {
  const { store, wifi, mic, radio } = makeRadio();
  await bootOnline(radio, store, wifi);

  radio.pressListen(0);
  radio.feedAudio(tone(BYTES_PER_SECOND + 2), 200);
  assert.equal(mic.open, true);

  radio.feedAudio(silence(END_QUIET_BYTES), 1_200);
  await radio.flush();
  assert.equal(mic.open, false);
  assert.equal(mic.stops, 1);
});

test("silence after the listen timeout closes the microphone and sends nothing", async () => {
  const { store, wifi, mic, cloud, radio } = makeRadio();
  await bootOnline(radio, store, wifi);

  radio.pressListen(0);
  radio.feedAudio(silence(320), LISTEN_TIMEOUT_MS);
  await radio.flush();

  assert.equal(mic.open, false);
  assert.equal(cloud.uploads.length, 0);
});

test("speech that starts in time is uploaded even if it continues past ten seconds", async () => {
  const { store, wifi, cloud, radio } = makeRadio();
  await bootOnline(radio, store, wifi);

  radio.pressListen(0);
  for (let at = 1_000; at <= 12_000; at += 1_000) {
    radio.feedAudio(tone(BYTES_PER_SECOND), at);
  }
  radio.feedAudio(silence(END_QUIET_BYTES), 12_800);
  await radio.flush();

  assert.equal(cloud.uploads.length, 1);
  assert.ok((cloud.uploads[0]?.audio.length ?? 0) >= BYTES_PER_SECOND * 11);
});

test("offline and error lamps differ from idle, listening, thinking, and speaking", () => {
  const states: RadioLampState[] = ["idle", "listening", "thinking", "speaking", "offline", "error"];
  const samples = new Map<RadioLampState, number[]>();
  for (const state of states) {
    const values: number[] = [];
    for (let t = 0; t < 3_000; t += LAMP_SAMPLE_MS) values.push(lampBrightness(state, t));
    samples.set(state, values);
  }

  const key = (state: RadioLampState) => (samples.get(state) ?? []).join(",");
  assert.notEqual(key("offline"), key("idle"));
  assert.notEqual(key("offline"), key("listening"));
  assert.notEqual(key("offline"), key("thinking"));
  assert.notEqual(key("offline"), key("speaking"));
  assert.notEqual(key("error"), key("idle"));
  assert.notEqual(key("error"), key("listening"));
  assert.notEqual(key("error"), key("thinking"));
  assert.notEqual(key("error"), key("speaking"));
  assert.notEqual(key("error"), key("offline"));
  assert.equal(lampDuty(0), 0);
  assert.ok(lampDuty(1) > lampDuty(0.45));
});

test("lost Wi-Fi shows offline, then reconnects and accepts a new question", async () => {
  const { store, wifi, mic, cloud, radio } = makeRadio();
  await bootOnline(radio, store, wifi);

  wifi.drop();
  radio.poll(1_000);
  assert.equal(radio.lamp, "offline");

  radio.pressListen(1_100);
  assert.equal(mic.starts, 0);
  assert.equal(cloud.uploads.length, 0);

  await radio.poll(1_000 + nextReconnectDelayMs(0));
  assert.equal(wifi.connected, true);
  assert.equal(radio.lamp, "idle");

  radio.pressListen(5_000);
  radio.feedAudio(tone(BYTES_PER_SECOND + 2), 5_200);
  radio.feedAudio(silence(END_QUIET_BYTES), 6_200);
  await radio.flush();
  assert.equal(cloud.uploads.length, 1);
});

test("reconnect delay grows and then stays capped", () => {
  assert.equal(nextReconnectDelayMs(0), 1_000);
  assert.equal(nextReconnectDelayMs(1), 2_000);
  assert.equal(nextReconnectDelayMs(2), 4_000);
  assert.ok(nextReconnectDelayMs(8) <= 30_000);
  assert.equal(nextReconnectDelayMs(8), nextReconnectDelayMs(20));
});

test("upload refuses an https endpoint with userinfo", async () => {
  await assert.rejects(
    () =>
      uploadUtterance({
        endpoint: "https://user:pass@example.supabase.co/functions/v1/radio-audio",
        token: TOKEN,
        audio: tone(64),
        fetchImpl: async () => new Response(null, { status: 204 }),
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "The cloud endpoint must use HTTPS.");
      return true;
    },
  );
});

test("upload labels little-endian PCM without calling it audio/L16", async () => {
  let contentType: string | null = null;
  await uploadUtterance({
    endpoint: ENDPOINT,
    token: TOKEN,
    audio: tone(32),
    fetchImpl: async (_url, init) => {
      contentType = new Headers(init?.headers).get("content-type");
      return new Response(null, { status: 204 });
    },
  });

  assert.equal(UPLOAD_CONTENT_TYPE.includes("audio/L16"), false);
  assert.equal(contentType, UPLOAD_CONTENT_TYPE);
  assert.match(UPLOAD_CONTENT_TYPE, /s16le/);
});

test("upload refuses a non-https endpoint and keeps the token out of the error", async () => {
  await assert.rejects(
    () =>
      uploadUtterance({
        endpoint: "http://example.supabase.co/functions/v1/radio-audio",
        token: TOKEN,
        audio: tone(64),
        fetchImpl: async () => new Response("no", { status: 500 }),
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message.includes(TOKEN), false);
      assert.equal(error.message, "The cloud endpoint must use HTTPS.");
      return true;
    },
  );
});

test("upload sends the device token to the configured https endpoint", async () => {
  const calls: Array<{ url: string; authorization: string | null; bodyBytes: number }> = [];
  await uploadUtterance({
    endpoint: ENDPOINT,
    token: TOKEN,
    audio: tone(128),
    fetchImpl: async (url, init) => {
      const headers = new Headers(init?.headers);
      const body = init?.body;
      calls.push({
        url: String(url),
        authorization: headers.get("authorization"),
        bodyBytes: body instanceof Uint8Array ? body.byteLength : Buffer.byteLength(String(body ?? "")),
      });
      return new Response(null, { status: 204 });
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, ENDPOINT);
  assert.equal(calls[0]?.authorization, `Bearer ${TOKEN}`);
  assert.equal(calls[0]?.bodyBytes, 128);
});

test("upload failures of timeout, 4xx, and 5xx become the same public error", async () => {
  const cases: Array<{ name: string; fetchImpl: typeof fetch }> = [
    {
      name: "timeout",
      fetchImpl: async () => {
        throw new Error(`connect timed out ${TOKEN}`);
      },
    },
    {
      name: "4xx",
      fetchImpl: async () => new Response(`denied ${TOKEN}`, { status: 401 }),
    },
    {
      name: "5xx",
      fetchImpl: async () => new Response(`upstream ${TOKEN}`, { status: 503 }),
    },
  ];

  for (const failure of cases) {
    await assert.rejects(
      () =>
        uploadUtterance({
          endpoint: ENDPOINT,
          token: TOKEN,
          audio: tone(32),
          fetchImpl: failure.fetchImpl,
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error, failure.name);
        assert.equal(error.message, "The audio upload failed.", failure.name);
        const dumped = `${error.message}\n${error.stack ?? ""}\n${error.cause instanceof Error ? error.cause.message : String(error.cause ?? "")}`;
        assert.equal(dumped.includes(TOKEN), false, failure.name);
        return true;
      },
    );
  }
});

test("an upload failure sets the error lamp and a later press still works", async () => {
  const { store, wifi, cloud, radio } = makeRadio();
  await bootOnline(radio, store, wifi);
  cloud.fail = "5xx";

  radio.pressListen(0);
  radio.feedAudio(tone(BYTES_PER_SECOND + 2), 200);
  radio.feedAudio(silence(END_QUIET_BYTES), 1_200);
  await radio.flush();
  assert.equal(radio.lamp, "error");

  cloud.fail = null;
  radio.pressListen(2_000);
  assert.equal(radio.lamp, "listening");
  radio.feedAudio(tone(BYTES_PER_SECOND + 2), 2_200);
  radio.feedAudio(silence(END_QUIET_BYTES), 3_200);
  await radio.flush();
  assert.equal(cloud.uploads.length, 1);
});

test("a failed audio buffer allocation shows the error lamp", async () => {
  const store = new MemoryRadioStore();
  const wifi = new FakeWifi();
  const mic = new FakeMic();
  const cloud = new FakeCloud();
  const radio = new StandaloneRadio({
    store,
    wifi,
    mic,
    cloud,
    allocateUtterance: () => null,
  });
  store.saveWifi(WIFI);
  store.saveCloud({ endpoint: ENDPOINT, token: TOKEN });
  await radio.start(0);
  await radio.poll(1_000);

  assert.equal(radio.lamp, "error");
  radio.pressListen(100);
  assert.equal(radio.lamp, "error");
  assert.equal(mic.starts, 0);
  assert.equal(cloud.uploads.length, 0);
});

test("missing cloud settings refuse the upload and show error", async () => {
  const { store, cloud, radio } = makeRadio();
  store.saveWifi(WIFI);
  await radio.start(0);

  radio.pressListen(0);
  radio.feedAudio(tone(BYTES_PER_SECOND + 2), 200);
  radio.feedAudio(silence(END_QUIET_BYTES), 1_200);
  await radio.flush();

  assert.equal(cloud.uploads.length, 0);
  assert.equal(radio.lamp, "error");
});
