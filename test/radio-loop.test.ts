import assert from "node:assert/strict";
import test from "node:test";

import { WebSocket as WsClient } from "ws";

import {
  acceptHouseSession,
  admitHouseClient,
  connectLocalHouse,
  decodeServerFrame,
  startHouseServer,
} from "../src/house-server.ts";
import { EN } from "../src/messages.ts";
import { completeChat } from "../src/provider.ts";
import type { ServerFrame } from "../src/device-loop.ts";

function tone(seconds: number): Buffer {
  const samples = 16_000 * seconds;
  const pcm = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) pcm.writeInt16LE(8_000, index * 2);
  return pcm;
}

function audioFrame(pcm: Buffer): string {
  return JSON.stringify({ type: "audio", pcmBase64: pcm.toString("base64") });
}

const END = JSON.stringify({ type: "end" });
const CANCEL = JSON.stringify({ type: "cancel" });

async function* lines(frames: readonly string[]): AsyncGenerator<string> {
  for (const frame of frames) yield frame;
}

async function messageText(data: unknown): Promise<string | null> {
  if (typeof data === "string") return data;
  if (data instanceof Blob) return data.text();
  return null;
}

function chat(onFetch: (usedTokens: number) => void) {
  return (command: string, usedTokens: number) =>
    completeChat({
      apiKey: "fake-key",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "local-model",
      providerId: "local-model",
      userText: command,
      tokenCap: 4_000,
      usedTokens,
      fetchImpl: async () => {
        onFetch(usedTokens);
        return Response.json({
          choices: [{ message: { content: "Hello." } }],
          usage: { total_tokens: 10 },
        });
      },
    });
}

test("three conversations through the house server each get a full token cap", async () => {
  const turns = 3;
  const frames: string[] = [];
  for (let turn = 0; turn < turns; turn += 1) frames.push(audioFrame(tone(2)), END);
  const spoken: string[] = [];
  let fetches = 0;
  let command = "";
  await acceptHouseSession({
    messages: lines(frames),
    send: () => undefined,
    transcribe: async () => "Hey Jarvis, what time is it?",
    complete: async (text, usedTokens) => {
      command = text;
      const result = await chat(() => {
        fetches += 1;
      })(text, usedTokens);
      return result;
    },
    speak: async (text) => {
      spoken.push(text);
      return { pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 };
    },
  });

  assert.equal(turns >= 3, true);
  assert.equal(command, "what time is it?");
  assert.equal(fetches, turns);
  assert.deepEqual(spoken, ["Hello.", "Hello.", "Hello."]);
  assert.equal(spoken.includes(EN.tokenCap), false);
});

test("text without a letter after the wake word is not sent", async () => {
  const texts = ["Hey Jarvis", "-", "0", "...", "Hey Jarvis 2"];
  const frames = texts.flatMap(() => [audioFrame(tone(2)), END]);
  const heard: string[] = [];
  let sent = 0;
  await acceptHouseSession({
    messages: lines(frames),
    send: () => undefined,
    transcribe: async () => {
      const line = texts[heard.length] ?? "";
      heard.push(line);
      return line;
    },
    complete: async () => {
      sent += 1;
      return { text: "no", calledModel: true, usedTokens: 0 };
    },
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });

  assert.deepEqual(heard, texts);
  assert.equal(sent, 0);
});

test("silence is not sent to speech recognition", async () => {
  let heard = 0;
  const replies: ServerFrame[] = [];
  await acceptHouseSession({
    messages: lines([audioFrame(Buffer.alloc(16_000 * 2)), END]),
    send: (frame) => {
      replies.push(frame);
    },
    transcribe: async () => {
      heard += 1;
      return "hello";
    },
    complete: async () => ({ text: "no", calledModel: true, usedTokens: 0 }),
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });

  assert.equal(heard, 0);
  assert.equal(replies[0]?.type, "listening");
});

test("a failed turn returns to idle and the next question is sent", async () => {
  const plan = ["throw", "Hey Jarvis what time is it"];
  const heard: string[] = [];
  let sent = 0;
  const replies: ServerFrame[] = [];
  await acceptHouseSession({
    messages: lines([audioFrame(tone(2)), END, audioFrame(tone(2)), END]),
    send: (frame) => {
      replies.push(frame);
    },
    transcribe: async () => {
      const step = plan[heard.length] ?? "";
      heard.push(step);
      if (step === "throw") throw new Error("stt down");
      return step;
    },
    complete: async (command) => {
      sent += 1;
      assert.equal(command, "what time is it");
      return { text: "Hello.", calledModel: true, usedTokens: 4 };
    },
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });

  assert.deepEqual(heard, plan);
  assert.equal(sent, 1);
  assert.equal(replies.some((frame) => frame.type === "error"), true);
  assert.equal(replies.some((frame) => frame.type === "speech"), true);
});

test("the reply path keeps the settled token count", async () => {
  let fetches = 0;
  let heard = 0;
  const frames: string[] = [];
  for (let turn = 0; turn < 4; turn += 1) frames.push(audioFrame(tone(2)), END);
  await acceptHouseSession({
    messages: lines(frames),
    send: () => undefined,
    usedTokens: 4_500,
    transcribe: async () => {
      heard += 1;
      return "Hey Jarvis what time is it";
    },
    complete: chat(() => {
      fetches += 1;
    }),
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });

  assert.equal(heard, 4);
  assert.equal(fetches, 3);
});

test("a cancel after the wake word starts the token cap over", async () => {
  let fetches = 0;
  const used: number[] = [];
  let transcripts = 0;
  await acceptHouseSession({
    messages: lines([audioFrame(tone(2)), END, CANCEL, audioFrame(tone(2)), END]),
    send: () => undefined,
    usedTokens: 4_500,
    transcribe: async () => {
      transcripts += 1;
      return transcripts === 1 ? "Hey Jarvis" : "what time is it";
    },
    complete: chat((usedTokens) => {
      fetches += 1;
      used.push(usedTokens);
    }),
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });

  assert.equal(fetches, 1);
  assert.deepEqual(used, [0]);
});

test("streamed audio reaches the house server and the reply comes back", async () => {
  let command = "";
  const server = await startHouseServer({
    host: "127.0.0.1",
    port: 0,
    pairingKey: PAIRING_KEY,
    transcribe: async () => "Hey Jarvis, what time is it?",
    complete: async (text) => {
      command = text;
      return { text: "It is three.", calledModel: true, usedTokens: 8 };
    },
    speak: async () => ({ pcm: Buffer.from([2, 0, 2, 0]), sampleRateHz: 22_050 }),
  });
  try {
    const socket = await connectLocalHouse(server.url, PAIRING_KEY);
    const speech = new Promise<string>((resolveSpeech, reject) => {
      const timer = setTimeout(() => reject(new Error("hung")), 2_000);
    socket.addEventListener("message", (event) => {
      void messageText(event.data).then((text) => {
        if (text === null || !text.includes("speech")) return;
        clearTimeout(timer);
        resolveSpeech(text);
      });
    });
    });
    socket.send(audioFrame(tone(2)));
    socket.send(END);
    const message = await speech;
    assert.equal(command, "what time is it?");
    assert.match(message, /"type":"speech"/);
    assert.equal(message.includes("Hey Jarvis"), false);
    socket.close();
  } finally {
    await server.close();
  }
});

test("a browser on another origin gets no transcript and no speech", async () => {
  let heard = 0;
  const server = await startHouseServer({
    host: "127.0.0.1",
    port: 0,
    pairingKey: PAIRING_KEY,
    transcribe: async () => {
      heard += 1;
      return "what time is it";
    },
    complete: async () => ({ text: "no", calledModel: true, usedTokens: 1 }),
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });
  try {
    for (const origin of [
      "https://evil.example",
      "null",
      "http://evil.local",
      "http://localhost.evil.com",
      "http://192.168.1.20:8097",
    ]) {
      assert.equal(await openOutcome(server.url, { Origin: origin }), "denied", origin);
    }
    const local = new WsClient(server.url, { headers: { "x-radio-days-key": PAIRING_KEY } });
    await new Promise<void>((resolveOpen, reject) => {
      const timer = setTimeout(() => reject(new Error("hung")), 2_000);
      local.once("open", () => {
        clearTimeout(timer);
        resolveOpen();
      });
    });
    const speech = new Promise<void>((resolveSpeech, reject) => {
      const timer = setTimeout(() => reject(new Error("hung")), 2_000);
      local.on("message", (data: unknown) => {
        const text = typeof data === "string" ? data : Buffer.isBuffer(data) ? data.toString("utf8") : "";
        if (!text.includes("speech")) return;
        clearTimeout(timer);
        resolveSpeech();
      });
    });
    local.send(audioFrame(tone(2)));
    local.send(END);
    await speech;
    local.close();
    assert.equal(heard, 1);
  } finally {
    await server.close();
  }
});

const PAIRING_KEY = "test-pairing-key";

function openOutcome(url: string, headers: Record<string, string>): Promise<"open" | "denied"> {
  return new Promise((resolveOutcome) => {
    const socket = new WsClient(url, { headers });
    const timer = setTimeout(() => {
      socket.terminate();
      resolveOutcome("denied");
    }, 1_000);
    socket.once("open", () => {
      clearTimeout(timer);
      socket.close();
      resolveOutcome("open");
    });
    socket.once("unexpected-response", () => {
      clearTimeout(timer);
      socket.terminate();
      resolveOutcome("denied");
    });
    socket.once("error", () => {
      clearTimeout(timer);
      resolveOutcome("denied");
    });
  });
}

test("a lookalike web origin is refused before the connection opens", async () => {
  let heard = 0;
  const server = await startHouseServer({
    host: "127.0.0.1",
    port: 0,
    pairingKey: PAIRING_KEY,
    transcribe: async () => {
      heard += 1;
      return "secret";
    },
    complete: async () => ({ text: "no", calledModel: true, usedTokens: 1 }),
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });
  try {
    for (const origin of ["http://localhost.evil.com", "http://evil.local", "https://evil.local:443"]) {
      const outcome = await openOutcome(server.url, { Origin: origin });
      assert.equal(outcome, "denied", origin);
    }
    const admin = await openOutcome(server.url, { Origin: "http://127.0.0.1:3000" });
    assert.equal(admin, "open");
    assert.equal(heard, 0);
  } finally {
    await server.close();
  }
});

test("a lan client cannot skip the pairing key with a localhost origin", () => {
  assert.equal(
    admitHouseClient({
      origin: "http://localhost",
      pairingKey: undefined,
      expectedKey: PAIRING_KEY,
      remoteAddress: "192.168.1.20",
    }),
    false,
  );
  assert.equal(
    admitHouseClient({
      origin: "http://localhost",
      pairingKey: undefined,
      expectedKey: PAIRING_KEY,
      remoteAddress: "::ffff:192.168.1.20",
    }),
    false,
  );
  assert.equal(
    admitHouseClient({
      origin: "http://localhost",
      pairingKey: PAIRING_KEY,
      expectedKey: PAIRING_KEY,
      remoteAddress: "192.168.1.20",
    }),
    true,
  );
  assert.equal(
    admitHouseClient({
      origin: "http://localhost",
      pairingKey: undefined,
      expectedKey: PAIRING_KEY,
      remoteAddress: "127.0.0.1",
    }),
    true,
  );
  assert.equal(
    admitHouseClient({
      origin: "http://127.0.0.1:3000",
      pairingKey: undefined,
      expectedKey: PAIRING_KEY,
      remoteAddress: "::ffff:127.0.0.1",
    }),
    true,
  );
});

test("a radio without a pairing key is refused before the connection opens", async () => {
  let heard = 0;
  const server = await startHouseServer({
    host: "127.0.0.1",
    port: 0,
    pairingKey: PAIRING_KEY,
    transcribe: async () => {
      heard += 1;
      return "secret";
    },
    complete: async () => ({ text: "no", calledModel: true, usedTokens: 1 }),
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });
  try {
    const missing = await openOutcome(server.url, {});
    const wrong = await openOutcome(server.url, { "x-radio-days-key": "other-key" });
    const paired = await openOutcome(server.url, { "x-radio-days-key": PAIRING_KEY });
    assert.equal(missing, "denied");
    assert.equal(wrong, "denied");
    assert.equal(paired, "open");
    assert.equal(heard, 0);
  } finally {
    await server.close();
  }
});

test("a frame without a sample rate is not a reply", () => {
  assert.equal(decodeServerFrame('{"type":"done","latencyMs":12}')?.type, "done");
  assert.equal(decodeServerFrame('{"type":"done"}'), null);
  assert.equal(decodeServerFrame('{"type":"speech","pcmBase64":"YQ=="}'), null);
  const speech = decodeServerFrame('{"type":"speech","pcmBase64":"YQ==","sampleRateHz":16000}');
  assert.equal(speech?.type, "speech");
  const quieter = decodeServerFrame('{"type":"speech","pcmBase64":"YQ==","sampleRateHz":16000,"volume":80}');
  assert.equal(quieter?.type === "speech" ? quieter.volume : undefined, 80);
  const ignored = decodeServerFrame('{"type":"speech","pcmBase64":"YQ==","sampleRateHz":16000,"volume":400}');
  assert.equal(ignored?.type, "speech");
  assert.equal(ignored?.type === "speech" ? ignored.volume : undefined, undefined);
});

test("audio after the listen window is dropped", async () => {
  let clock = 0;
  let heard = 0;
  await acceptHouseSession({
    now: () => clock,
    messages: (async function* frames() {
      yield audioFrame(tone(2));
      clock = 11_000;
      yield audioFrame(tone(2));
      yield END;
    })(),
    send: () => undefined,
    transcribe: async () => {
      heard += 1;
      return "what time is it";
    },
    complete: async () => ({ text: "no", calledModel: true, usedTokens: 0 }),
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });
  assert.equal(heard, 0);
});

test("an oversized audio frame is not transcribed", async () => {
  let heard = 0;
  await acceptHouseSession({
    messages: lines([JSON.stringify({ type: "audio", pcmBase64: "A".repeat(2_000_001) }), END]),
    send: () => undefined,
    transcribe: async () => {
      heard += 1;
      return "hello";
    },
    complete: async () => ({ text: "no", calledModel: true, usedTokens: 0 }),
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });
  assert.equal(heard, 0);
});

test("a public house address is refused before any connection", async () => {
  await assert.rejects(connectLocalHouse("ws://8.8.8.8:9"), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, EN.serverRemote);
    return true;
  });
  await assert.rejects(
    () =>
      startHouseServer({
        host: "8.8.8.8",
        port: 9,
        pairingKey: PAIRING_KEY,
        transcribe: async () => {
          throw new Error("transcribe");
        },
        complete: async () => {
          throw new Error("complete");
        },
        speak: async () => {
          throw new Error("speak");
        },
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, EN.serverRemote);
      return true;
    },
  );
});
