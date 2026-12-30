import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { Lamp } from "../src/lamp.ts";
import { EN } from "../src/messages.ts";
import { handleHeard, type HeardInput } from "../src/turn.ts";

function heard(overrides: Partial<HeardInput> = {}): HeardInput {
  return {
    text: "what time is it",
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

test("the spoken words are the request, with nothing stripped", async () => {
  let command = "";
  const answered = await handleHeard(
    heard({
      text: "Hey Jarvis, what time is it?",
      complete: async (text) => {
        command = text;
        return { text: "It is three.", calledModel: true };
      },
      speak: async () => ({ firstByteAt: 1_100 }),
    }),
  );
  assert.equal(command, "Hey Jarvis, what time is it?");
  assert.equal(answered.reply, "It is three.");
});

test("an English question speaks one reply and returns to idle", async () => {
  const lamp = new Lamp();
  const spoken: string[] = [];
  const answered = await handleHeard(
    heard({
      lamp,
      text: "what time is it",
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
  assert.deepEqual(lamp.history, ["idle", "thinking", "idle"]);
});

test("a question in one breath gets one spoken answer", async () => {
  const spoken: string[] = [];
  const answered = await handleHeard(
    heard({
      text: "what time is it",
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

test("push-to-talk starts a turn", async () => {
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

test("speech before the button is not sent", async () => {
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
  for (const text of ["-", "0", "...", " - ", "0."]) {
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

test("an empty transcript does not call the model", async () => {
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

test("playback does not start a turn", async () => {
  let completed = false;
  const answered = await handleHeard(
    heard({
      text: "what time is it",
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
      text: "hello",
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
      text: "hello",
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

test("a markdown reply is spoken as plain text", async () => {
  const spoken: string[] = [];
  const answered = await handleHeard(
    heard({
      text: "vad är klockan",
      complete: async () => ({
        text: "**Klockan** är [tre](https://example.com).",
        calledModel: true,
      }),
      speak: async (text) => {
        spoken.push(text);
        return { firstByteAt: 1_100 };
      },
    }),
  );

  assert.deepEqual(spoken, ["Klockan är tre."]);
  assert.equal(answered.reply, "Klockan är tre.");
});

test("speech recognition defaults to English and uses Swedish only when that language is clear", () => {
  const chosen = spawnSync(
    "python3",
    [
      "-c",
      [
        "import importlib.util",
        "spec = importlib.util.spec_from_file_location('voice_worker', 'scripts/voice-worker.py')",
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "cases = [('sv', 0.99), ('sv', 0.49), ('en', 0.91), ('en', 0.2), ('no', 0.88), ('', 0.0), (None, None)]",
        "print('\\n'.join(mod.choose_listen_language(detected, probability) for detected, probability in cases))",
      ].join("\n"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(chosen.status, 0, chosen.stderr);
  assert.deepEqual(chosen.stdout.trim().split("\n"), ["sv", "en", "en", "en", "en", "en", "en"]);
});
