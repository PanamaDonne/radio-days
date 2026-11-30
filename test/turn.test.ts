import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { Lamp } from "../src/lamp.ts";
import { EN } from "../src/messages.ts";
import { commandFromTranscript, handleHeard, type HeardInput } from "../src/turn.ts";

function heard(overrides: Partial<HeardInput> = {}): HeardInput {
  return {
    text: "Hey Jarvis",
    playbackActive: false,
    pushToTalk: false,
    armed: true,
    speechEndedAt: 1_000,
    lamp: new Lamp(),
    complete: async () => {
      throw new Error("complete should not run");
    },
    speak: async () => {
      throw new Error("speak should not run");
    },
    ...overrides,
  };
}

test("the wake word is stripped and an English question gets one spoken answer", () => {
  assert.equal(commandFromTranscript("Hey Jarvis, what time is it?"), "what time is it?");
  assert.equal(commandFromTranscript("HEY, JARVIS!"), "");
  assert.equal(commandFromTranscript("what time is it"), "what time is it");
});

test("a wake followed by an English question speaks one reply and returns to idle", async () => {
  const lamp = new Lamp();
  const woken = await handleHeard(heard({ lamp, text: "Hey Jarvis" }));

  assert.equal(woken.armed, true);
  assert.equal(woken.spoke, false);
  assert.equal(lamp.state, "listening");

  const spoken: string[] = [];
  const answered = await handleHeard(
    heard({
      lamp,
      text: "what time is it",
      armed: true,
      speechEndedAt: 2_000,
      complete: async (command) => {
        assert.equal(command, "what time is it");
        return { text: "It is three.", calledModel: true, usedTokens: 40 };
      },
      speak: async (text) => {
        spoken.push(text);
        return { firstByteAt: 2_300 };
      },
    }),
  );

  assert.equal(answered.spoke, true);
  assert.equal(answered.reply, "It is three.");
  assert.equal(answered.usedTokens, 40);
  assert.equal(answered.latencyMs, 300);
  assert.deepEqual(spoken, ["It is three."]);
  assert.equal(lamp.state, "idle");
  assert.deepEqual(lamp.history, ["idle", "listening", "thinking", "idle"]);
});

test("the wake word and the question in one breath get one spoken answer", async () => {
  const spoken: string[] = [];
  const answered = await handleHeard(
    heard({
      text: "Hey Jarvis what time is it",
      complete: async (command) => {
        assert.equal(command, "what time is it");
        return { text: "It is three.", calledModel: false };
      },
      speak: async (text) => {
        spoken.push(text);
        return { firstByteAt: 1_250 };
      },
    }),
  );

  assert.equal(answered.reply, "It is three.");
  assert.equal(answered.latencyMs, 250);
  assert.deepEqual(spoken, ["It is three."]);
});

test("push-to-talk starts a turn without the wake word", async () => {
  const answered = await handleHeard(
    heard({
      text: "hello",
      armed: false,
      pushToTalk: true,
      complete: async (command) => ({ text: `answer ${command}`, calledModel: false }),
      speak: async () => ({ firstByteAt: 1_100 }),
    }),
  );

  assert.equal(answered.reply, "answer hello");
  assert.equal(answered.armed, false);
});

test("speech before the wake word is not sent", async () => {
  let called = false;
  const answered = await handleHeard(
    heard({
      text: "what time is it",
      armed: false,
      complete: async () => {
        called = true;
        return { text: "no", calledModel: true };
      },
    }),
  );

  assert.equal(called, false);
  assert.equal(answered.armed, false);
  assert.equal(answered.spoke, false);
});

test("a follow-up with no letter is not sent to the model", async () => {
  for (const text of ["-", "0", "...", " - ", "0.", "Hey Jarvis 2"]) {
    let called = false;
    const answered = await handleHeard(
      heard({
        text,
        armed: true,
        complete: async () => {
          called = true;
          return { text: "no", calledModel: true };
        },
      }),
    );
    assert.equal(called, false, text);
    assert.equal(answered.armed, true, text);
    assert.equal(answered.spoke, false, text);
  }
});

test("an empty transcript after the wake word does not call the model", async () => {
  let called = false;
  const answered = await handleHeard(
    heard({
      text: "   ",
      armed: true,
      complete: async () => {
        called = true;
        return { text: "no", calledModel: true };
      },
    }),
  );

  assert.equal(called, false);
  assert.equal(answered.armed, true);
  assert.equal(answered.spoke, false);
});

test("playback of Hey Jarvis does not start a turn", async () => {
  let completed = false;
  const answered = await handleHeard(
    heard({
      text: "Hey Jarvis",
      playbackActive: true,
      complete: async () => {
        completed = true;
        return { text: "no", calledModel: false };
      },
    }),
  );

  assert.equal(completed, false);
  assert.equal(answered.spoke, false);
  assert.equal(answered.lamp.state, "idle");
});

test("a provider error is spoken and the radio stays up", async () => {
  const lamp = new Lamp();
  const spoken: string[] = [];
  const answered = await handleHeard(
    heard({
      lamp,
      text: "Hey Jarvis hello",
      complete: async () => {
        throw new Error("provider down");
      },
      speak: async (text) => {
        spoken.push(text);
        return { firstByteAt: 1_200 };
      },
    }),
  );

  assert.equal(answered.reply, EN.failed);
  assert.equal(answered.armed, false);
  assert.equal(answered.spoke, true);
  assert.deepEqual(spoken, [EN.failed]);
  assert.equal(lamp.state, "idle");
});

test("a failure to speak still returns the radio to idle", async () => {
  const lamp = new Lamp();
  const answered = await handleHeard(
    heard({
      lamp,
      text: "Hey Jarvis hello",
      complete: async () => {
        throw new Error("provider down");
      },
      speak: async () => {
        throw new Error("speaker down");
      },
    }),
  );

  assert.equal(answered.armed, false);
  assert.equal(answered.spoke, false);
  assert.equal(lamp.state, "idle");
});

test("the voice worker keeps audio in memory and listens in English", () => {
  const source = readFileSync("scripts/voice-worker.py", "utf8");
  assert.equal(source.includes("NamedTemporaryFile"), false);
  assert.equal(source.includes("tempfile"), false);
  assert.equal(source.includes("vad_filter=True"), true);
  assert.equal(source.includes("local_files_only=offline"), true);
  assert.equal(source.includes('language="en"'), true);
  assert.equal(source.includes("en_US-amy-medium"), true);
  assert.equal(source.includes("Systran/faster-whisper-base.en"), true);
});

test("the wake worker scores the builtin Hey Jarvis model and keeps audio in memory", () => {
  const source = readFileSync("scripts/wake-worker.py", "utf8");
  assert.equal(source.includes("NamedTemporaryFile"), false);
  assert.equal(source.includes("tempfile"), false);
  assert.equal(source.includes("RADIO_DAYS_API_KEY"), false);
  assert.match(source, /Model\.HEY_JARVIS/);
  assert.match(source, /process_streaming_prob/);
  assert.match(source, /model\.reset\(\)/);
});
