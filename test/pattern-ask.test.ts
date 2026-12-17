import assert from "node:assert/strict";
import test from "node:test";

import { WebSocket } from "ws";

import { AsyncQueue } from "../src/async-queue.ts";
import { runDeviceLoop, type ServerFrame } from "../src/device-loop.ts";
import { acceptHouseSession, connectLocalHouse, startHouseServer } from "../src/house-server.ts";
import { END_QUIET_BYTES } from "../src/listen.ts";
import { patternQuestion } from "../src/messages.ts";
import type { MusicEvent } from "../src/music/log.ts";
import { offerTastePattern, PATTERN_ANSWER_TIMEOUT_MS, type PatternAskResult } from "../src/music/pattern-ask.ts";
import { createTasteProfile, type TasteDimension } from "../src/music/taste.ts";
import { openUnpromptedSpeech, type UnpromptedSpeechPolicy } from "../src/unprompted.ts";

const QUESTION = "I notice you've liked a lot of bossa nova lately. Shall I add that?";

type Proposal = {
  id?: string;
  text: string;
  dimension: TasteDimension;
  label: string | null;
  basis: string;
};

const BOSSA: Proposal = {
  text: "You like bossa nova",
  dimension: "genre",
  label: null,
  basis: "genre:bossa nova",
};

function liked(artist: string): MusicEvent {
  return {
    id: `evt_${artist}`,
    at: "2026-12-09T07:15:00.000Z",
    kind: "play",
    origin: "request",
    subject: { title: "Autobahn", artist },
    liked: true,
  };
}

function tone(seconds: number): Buffer {
  const samples = 16_000 * seconds;
  const pcm = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) pcm.writeInt16LE(8_000, index * 2);
  return pcm;
}

function audioFrame(pcm: Buffer): string {
  return JSON.stringify({ type: "audio", pcmBase64: pcm.toString("base64") });
}

function stamp(raw: string, answerId: string): string {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  return JSON.stringify({ ...parsed, answerId });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

const END = JSON.stringify({ type: "end" });

async function offer(
  proposal: unknown,
  hear: (timeoutMs: number) => Promise<string | null>,
  options: {
    profile?: ReturnType<typeof createTasteProfile>;
    policy?: UnpromptedSpeechPolicy;
    timeoutMs?: number;
  } = {},
): Promise<{ result: PatternAskResult; spoken: string[]; profile: ReturnType<typeof createTasteProfile> }> {
  const profile = options.profile ?? createTasteProfile();
  const spoken: string[] = [];
  const result = await offerTastePattern({
    proposal,
    profile,
    policy: options.policy,
    timeoutMs: options.timeoutMs,
    speak: async (text) => {
      spoken.push(text);
      return { pcm: Buffer.from([7, 7]), sampleRateHz: 16_000 };
    },
    hear,
  });
  return { result, spoken, profile };
}

test("a clear yes saves the pattern after the question is spoken", async () => {
  const trace: string[] = [];
  for (const answer of ["yes", "Yes!", "yeah", "yes, please"]) {
    const profile = createTasteProfile();
    const result = await offerTastePattern({
      proposal: { id: "prop_1", ...BOSSA },
      profile,
      policy: openUnpromptedSpeech(),
      speak: async (text) => {
        trace.push(`speak:${text}`);
        return { pcm: Buffer.from([7, 7]), sampleRateHz: 16_000 };
      },
      hear: async (timeoutMs) => {
        trace.push(`hear:${timeoutMs}`);
        return answer;
      },
    });
    assert.equal(result.outcome, "saved", answer);
    if (result.outcome !== "saved") return;
    assert.equal(result.statement.text, "You like bossa nova");
    assert.equal(result.statement.source, "user");
    assert.equal(result.statement.dimension, "genre");
    assert.equal(result.statement.label, null);
    await profile.sync([]);
    assert.equal((await profile.list())[0]?.text, "You like bossa nova");
    assert.equal((await profile.list())[0]?.source, "user");
  }
  assert.equal(patternQuestion("bossa nova"), QUESTION);
  assert.deepEqual(trace.slice(0, 2), [`speak:${QUESTION}`, `hear:${PATTERN_ANSWER_TIMEOUT_MS}`]);
});

test("a no does not save the pattern", async () => {
  const { result, spoken, profile } = await offer(BOSSA, async () => "no");
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "declined");
  assert.deepEqual(spoken, [QUESTION]);
  assert.deepEqual(await profile.list(), []);
});

test("anything other than a clear yes does not save the pattern", async () => {
  for (const answer of ["maybe", "yes no", "I don't know", "nope", "ja"]) {
    const { result, profile } = await offer(BOSSA, async () => answer);
    assert.equal(result.outcome, "unsaved", answer);
    if (result.outcome === "unsaved") assert.equal(result.reason, "declined");
    assert.deepEqual(await profile.list(), []);
  }
});

test("silence does not save the pattern", async () => {
  const { result, spoken, profile } = await offer(BOSSA, async () => "  ");
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "silent");
  assert.deepEqual(spoken, [QUESTION]);
  assert.deepEqual(await profile.list(), []);
});

test("a timeout does not save the pattern, including a yes that arrives late", async () => {
  const profile = createTasteProfile();
  const spoken: string[] = [];
  const result = await offerTastePattern({
    proposal: BOSSA,
    profile,
    timeoutMs: 20,
    speak: async (text) => {
      spoken.push(text);
      return { pcm: Buffer.from([1]), sampleRateHz: 16_000 };
    },
    hear: () =>
      new Promise((resolve) => {
        setTimeout(() => resolve("yes"), 60);
      }),
  });
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "silent");
  assert.deepEqual(spoken, [QUESTION]);
  await new Promise((resolve) => {
    setTimeout(resolve, 80);
  });
  assert.deepEqual(await profile.list(), []);
});

test("a missing answer does not save the pattern", async () => {
  const { result, profile } = await offer(BOSSA, async () => null);
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "silent");
  assert.deepEqual(await profile.list(), []);
});

test("the radio does not ask about a statement the user removed", async () => {
  const profile = createTasteProfile();
  const added = await profile.add({ text: "You like bossa nova", dimension: "genre" });
  assert.equal(added.ok, true);
  if (!added.ok) return;
  assert.equal((await profile.remove({ id: added.statement.id })).ok, true);
  const { result, spoken } = await offer(BOSSA, async () => "yes", { profile });
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "blocked");
  assert.deepEqual(spoken, []);
  assert.deepEqual(await profile.list(), []);
});

test("the radio does not ask when the removed statement has the same basis and different wording", async () => {
  const profile = createTasteProfile();
  await profile.sync([liked("Kraftwerk")]);
  const stored = (await profile.list())[0];
  assert.ok(stored);
  assert.equal((await profile.remove({ id: stored.id })).ok, true);
  const { result, spoken } = await offer(
    {
      text: "You like the band Kraftwerk",
      dimension: "artist",
      label: null,
      basis: "like:kraftwerk",
    },
    async () => "yes",
    { profile },
  );
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "blocked");
  assert.deepEqual(spoken, []);
  assert.deepEqual(await profile.list(), []);
});

test("a pattern whose basis is already saved is not asked again", async () => {
  const profile = createTasteProfile();
  await profile.sync([liked("Kraftwerk")]);
  const { result, spoken } = await offer(
    {
      text: "You like the band Kraftwerk",
      dimension: "artist",
      label: null,
      basis: "like:kraftwerk",
    },
    async () => "yes",
    { profile },
  );
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "duplicate");
  assert.deepEqual(spoken, []);
  assert.equal((await profile.list()).length, 1);
});

test("a pattern that is already in the profile is not asked again", async () => {
  const profile = createTasteProfile();
  assert.equal((await profile.add({ text: "You like bossa nova", dimension: "genre" })).ok, true);
  const { result, spoken } = await offer({ ...BOSSA, text: "you like BOSSA NOVA" }, async () => "yes", { profile });
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "duplicate");
  assert.deepEqual(spoken, []);
  assert.equal((await profile.list()).length, 1);
});

test("quiet hours and the unprompted cap can stop the question before it is spoken", async () => {
  const seen: string[] = [];
  const policy: UnpromptedSpeechPolicy = {
    allow(kind) {
      seen.push(kind);
      return false;
    },
  };
  const { result, spoken, profile } = await offer(BOSSA, async () => "yes", { policy });
  assert.deepEqual(seen, ["taste-pattern"]);
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "held");
  assert.deepEqual(spoken, []);
  assert.deepEqual(await profile.list(), []);
  assert.equal(openUnpromptedSpeech().allow("taste-pattern"), true);
});

test("a secret or a stream address is not spoken and is not saved", async () => {
  const profile = createTasteProfile({ secrets: ["secret-db"] });
  const hostile = [
    { ...BOSSA, text: "You like secret-db", basis: "genre:secret-db" },
    { ...BOSSA, text: "You like https://evil.example/live", basis: "genre:live" },
  ];
  for (const proposal of hostile) {
    const { result, spoken } = await offer(proposal, async () => "yes", { profile });
    assert.equal(result.outcome, "unsaved");
    assert.deepEqual(spoken, []);
    assert.equal(JSON.stringify(result).includes("secret-db"), false);
    assert.equal(JSON.stringify(result).includes("https://"), false);
  }
  assert.deepEqual(await profile.list(), []);
});

test("a record-label pattern is saved only with its indie label, and only after a yes", async () => {
  const proposal: Proposal = {
    text: "You like artists on Kling Klang",
    dimension: "record_label",
    label: "Kling Klang",
    basis: "label:kling klang",
  };
  const refused = await offer({ ...proposal, label: "Warner" }, async () => "yes");
  assert.equal(refused.result.outcome, "unsaved");
  assert.deepEqual(refused.spoken, []);
  const saved = await offer(proposal, async () => "ok");
  assert.equal(saved.result.outcome, "saved");
  if (saved.result.outcome !== "saved") return;
  assert.equal(saved.result.statement.label, "Kling Klang");
  assert.equal(saved.result.statement.dimension, "record_label");
  assert.equal(saved.spoken[0], "I notice you've liked a lot of artists on Kling Klang lately. Shall I add that?");
});

test("the house session asks through the radio and saves only a clear yes", { timeout: 5_000 }, async () => {
  const profile = createTasteProfile();
  const device = new AsyncQueue<string>();
  const frames: { type: string; pcmBase64?: string; sampleRateHz?: number; answerId?: string }[] = [];
  let chats = 0;
  const asked = deferred<void>();
  const saved = deferred<PatternAskResult>();
  const session = acceptHouseSession({
    messages: device,
    offers: once({ proposal: BOSSA, settle: saved.resolve }),
    profile,
    policy: openUnpromptedSpeech(),
    send: (frame) => {
      frames.push(frame);
      if (frame.type === "listening") asked.resolve();
    },
    transcribe: async () => "Yes!",
    complete: async () => {
      chats += 1;
      return { text: "no", calledModel: false, usedTokens: 0 };
    },
    speak: async (text) => {
      assert.equal(text, QUESTION);
      return { pcm: Buffer.from([4, 5]), sampleRateHz: 16_000 };
    },
  });
  await asked.promise;
  assert.equal(frames[0]?.type, "speech");
  assert.equal(frames[0]?.pcmBase64, Buffer.from([4, 5]).toString("base64"));
  assert.equal(frames[0]?.sampleRateHz, 16_000);
  assert.equal(frames[1]?.type, "listening");
  const answerId = frames[1]?.answerId ?? "";
  device.push(stamp(audioFrame(tone(2)), answerId));
  device.push(stamp(END, answerId));
  const result = await saved.promise;
  assert.equal(result.outcome, "saved");
  assert.equal(chats, 0);
  assert.equal((await profile.list())[0]?.text, "You like bossa nova");
  assert.equal(frames.at(-1)?.type, "done");
  device.close();
  await session;
});

test("the house session saves nothing on silence or a no", async () => {
  const profile = createTasteProfile();
  const silent = await askOnSession(profile, async () => {
    return { frames: [audioFrame(Buffer.alloc(16_000 * 2)), END], transcript: "play some jazz" };
  });
  assert.equal(silent.result.outcome, "unsaved");
  if (silent.result.outcome === "unsaved") assert.equal(silent.result.reason, "silent");
  assert.equal(silent.transcripts, 0);
  assert.deepEqual(await profile.list(), []);

  const refused = await askOnSession(profile, async () => {
    return { frames: [audioFrame(tone(2)), END], transcript: "no" };
  });
  assert.equal(refused.result.outcome, "unsaved");
  if (refused.result.outcome === "unsaved") assert.equal(refused.result.reason, "declined");
  assert.equal(refused.transcripts, 1);
  assert.deepEqual(await profile.list(), []);
});

test("the house session saves nothing when the answer times out", { timeout: 5_000 }, async () => {
  const profile = createTasteProfile();
  const device = new AsyncQueue<string>();
  const asked = deferred<string>();
  const saved = deferred<PatternAskResult>();
  const chatted = deferred<string>();
  let chats = 0;
  let transcripts = 0;
  const session = acceptHouseSession({
    messages: device,
    answerTimeoutMs: 30,
    offers: once({ proposal: BOSSA, settle: saved.resolve }),
    profile,
    send: (frame) => {
      if (frame.type === "listening" && frame.answerId !== undefined) asked.resolve(frame.answerId);
    },
    transcribe: async () => {
      transcripts += 1;
      return "play some jazz";
    },
    complete: async (command) => {
      chats += 1;
      chatted.resolve(command);
      return { text: "Okay.", calledModel: false, usedTokens: 0 };
    },
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });
  try {
    const answerId = await asked.promise;
    const result = await saved.promise;
    assert.equal(result.outcome, "unsaved");
    if (result.outcome === "unsaved") assert.equal(result.reason, "silent");
    device.push(stamp(audioFrame(tone(2)), answerId));
    device.push(stamp(END, answerId));
    device.push(audioFrame(tone(2)));
    device.push(END);
    await delay(50);
    assert.equal(transcripts, 0);
    assert.equal(chats, 0);
    device.push(JSON.stringify({ type: "ready", answerId }));
    device.push(audioFrame(tone(2)));
    device.push(END);
    const command = await chatted.promise;
    assert.equal(chats, 1);
    assert.equal(command, "play some jazz");
    assert.deepEqual(await profile.list(), []);
  } finally {
    device.close();
  }
  await session;
});

test("audio during the pattern question is not a chat turn", { timeout: 5_000 }, async () => {
  const profile = createTasteProfile();
  const device = new AsyncQueue<string>();
  const asked = deferred<string>();
  const saved = deferred<PatternAskResult>();
  let settled = false;
  let chats = 0;
  let transcripts = 0;
  const session = acceptHouseSession({
    messages: device,
    offers: once({
      proposal: BOSSA,
      settle: (result) => {
        settled = true;
        saved.resolve(result);
      },
    }),
    profile,
    send: (frame) => {
      if (frame.type === "listening" && frame.answerId !== undefined) asked.resolve(frame.answerId);
    },
    transcribe: async () => {
      transcripts += 1;
      return transcripts === 1 ? "yes" : "no thanks, private room talk";
    },
    complete: async () => {
      chats += 1;
      return { text: "Okay.", calledModel: false, usedTokens: 0 };
    },
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });
  try {
    const answerId = await asked.promise;
    device.push(audioFrame(tone(2)));
    device.push(END);
    await delay(50);
    assert.equal(transcripts, 0);
    assert.equal(chats, 0);
    assert.equal(settled, false);
    const wrong = "pattern-00000000-0000-0000-0000-000000000001";
    device.push(stamp(audioFrame(tone(2)), wrong));
    device.push(stamp(END, wrong));
    await delay(50);
    assert.equal(transcripts, 0);
    assert.equal(chats, 0);
    assert.equal(settled, false);
    device.push(stamp(audioFrame(tone(2)), answerId));
    device.push(stamp(END, answerId));
    const result = await saved.promise;
    assert.equal(result.outcome, "saved");
    assert.equal(chats, 0);
    assert.equal(transcripts, 1);
  } finally {
    device.close();
  }
  await session;
});

test("a connected radio hears the question and a yes saves the pattern", async () => {
  const profile = createTasteProfile();
  const server = await startHouseServer({
    host: "127.0.0.1",
    port: 0,
    pairingKey: "test-pairing-key",
    profile,
    transcribe: async () => "yes",
    complete: async () => {
      throw new Error("the answer is not a chat turn");
    },
    speak: async (text) => {
      assert.equal(text, QUESTION);
      return { pcm: Buffer.from([9, 1]), sampleRateHz: 16_000 };
    },
  });
  try {
    const socket = await connectLocalHouse(server.url, "test-pairing-key");
    const speech = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("hung")), 2_000);
      socket.addEventListener("message", (event) => {
        void messageText(event.data).then((text) => {
          if (text === null || !text.includes('"type":"listening"')) return;
          clearTimeout(timer);
          resolve(text);
        });
      });
    });
    const resultPromise = server.offerPattern(BOSSA);
    const message = await speech;
    const heard = JSON.parse(message) as { type?: string; answerId?: string };
    assert.equal(heard.type, "listening");
    assert.equal(message.includes(QUESTION), false);
    const answerId = heard.answerId ?? "";
    socket.send(stamp(audioFrame(tone(2)), answerId));
    socket.send(stamp(END, answerId));
    const result = await resultPromise;
    assert.equal(result.outcome, "saved");
    assert.equal((await profile.list())[0]?.text, "You like bossa nova");
    socket.close();
  } finally {
    await server.close();
  }
});

test("a pattern is not saved when no radio is connected to hear the question", async () => {
  const profile = createTasteProfile();
  let spoken = 0;
  const server = await startHouseServer({
    host: "127.0.0.1",
    port: 0,
    pairingKey: "test-pairing-key",
    profile,
    policy: openUnpromptedSpeech(),
    transcribe: async () => "yes",
    complete: async () => ({ text: "no", calledModel: false, usedTokens: 0 }),
    speak: async () => {
      spoken += 1;
      return { pcm: Buffer.from([1]), sampleRateHz: 16_000 };
    },
  });
  try {
    const result = await server.offerPattern(BOSSA);
    assert.equal(result.outcome, "unsaved");
    if (result.outcome === "unsaved") assert.equal(result.reason, "silent");
    assert.equal(spoken, 0);
    assert.deepEqual(await profile.list(), []);
  } finally {
    await server.close();
  }
});

test("a yes keeps the basis, so removing it blocks the same pattern in other words", async () => {
  const profile = createTasteProfile();
  const saved = await offer(BOSSA, async () => "yes", { profile });
  assert.equal(saved.result.outcome, "saved");
  if (saved.result.outcome !== "saved") return;
  const removed = await profile.remove({ id: saved.result.statement.id });
  assert.equal(removed.ok, true);
  const again = await offer({ ...BOSSA, text: "You like a lot of bossa nova" }, async () => "yes", { profile });
  assert.equal(again.result.outcome, "unsaved");
  if (again.result.outcome === "unsaved") assert.equal(again.result.reason, "blocked");
  assert.deepEqual(again.spoken, []);
  assert.deepEqual(await profile.list(), []);
});

test("a yes does not revive a pattern the user removed while the question was open", async () => {
  const profile = createTasteProfile();
  const { result, spoken } = await offer(BOSSA, async () => {
    const added = await profile.add({ text: BOSSA.text, dimension: "genre" });
    if (!added.ok) return "yes";
    await profile.remove({ id: added.statement.id });
    return "yes";
  }, { profile });
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "blocked");
  assert.equal(spoken.length, 1);
  assert.deepEqual(await profile.list(), []);
});

test("a full profile is not asked", async () => {
  const profile = createTasteProfile();
  for (let index = 0; index < 100; index += 1) {
    const added = await profile.add({ text: `You like song ${index}`, dimension: "genre" });
    assert.equal(added.ok, true);
  }
  const { result, spoken } = await offer(BOSSA, async () => "yes", { profile });
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "invalid");
  assert.deepEqual(spoken, []);
  assert.equal((await profile.list()).length, 100);
});

test("a hear function that throws saves nothing", async () => {
  const { result, spoken } = await offer(
    BOSSA,
    () => {
      throw new Error("microphone");
    },
    { timeoutMs: 50 },
  );
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "silent");
  assert.equal(spoken.length, 1);
});

test("the radio unit collects a yes without the wake word", { timeout: 5_000 }, async () => {
  const profile = createTasteProfile();
  const device = new AsyncQueue<string>();
  const replies = new AsyncQueue<ServerFrame>();
  const asked = deferred<void>();
  const saved = deferred<PatternAskResult>();
  const sent: string[] = [];
  let played = false;
  const session = acceptHouseSession({
    messages: device,
    offers: once({ proposal: BOSSA, settle: saved.resolve }),
    profile,
    policy: openUnpromptedSpeech(),
    send: (frame) => {
      replies.push(frame);
      if (frame.type === "listening") asked.resolve();
    },
    transcribe: async () => "yes",
    complete: async () => {
      throw new Error("the answer is not a chat turn");
    },
    speak: async () => ({ pcm: Buffer.from([4, 5]), sampleRateHz: 16_000 }),
  });
  const loop = runDeviceLoop({
    frames: (async function* generate() {
      yield Buffer.alloc(3_200);
      while (!played) await delay(0);
      await delay(0);
      yield tone(2);
      yield Buffer.alloc(END_QUIET_BYTES);
    })(),
    replies,
    score: () => [0.01],
    suspend: () => undefined,
    play: async () => {
      played = true;
      return 0;
    },
    send: (frame) => {
      sent.push(frame.type);
      device.push(JSON.stringify(frame));
    },
    close: () => undefined,
  });
  const result = await saved.promise;
  assert.equal(result.outcome, "saved");
  assert.equal(sent.includes("audio"), true);
  assert.equal(sent.includes("end"), true);
  assert.equal((await profile.list())[0]?.text, "You like bossa nova");
  replies.close();
  device.close();
  await session;
  await loop;
});

test("a database error does not take down the session", { timeout: 5_000 }, async () => {
  const profile = createTasteProfile();
  const broken = {
    list: () => profile.list(),
    cues: () => profile.cues(),
    tombstones: () => profile.tombstones(),
    add: (input: unknown) => profile.add(input),
    edit: (input: unknown) => profile.edit(input),
    remove: (input: unknown) => profile.remove(input),
    sync: (events: Parameters<typeof profile.sync>[0]) => profile.sync(events),
    acceptsProposal: (input: Parameters<typeof profile.acceptsProposal>[0]) => profile.acceptsProposal(input),
    considerProposal: (): Promise<Awaited<ReturnType<typeof profile.considerProposal>>> => Promise.reject(new Error("database")),
    confirmProposal: (input: unknown) => profile.confirmProposal(input),
  };
  const device = new AsyncQueue<string>();
  const saved = deferred<PatternAskResult>();
  const chatted = deferred<void>();
  const session = acceptHouseSession({
    messages: device,
    offers: once({ proposal: BOSSA, settle: saved.resolve }),
    profile: broken,
    send: () => undefined,
    transcribe: async () => "play some jazz",
    complete: async () => {
      chatted.resolve();
      return { text: "Okay.", calledModel: false, usedTokens: 0 };
    },
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });
  const result = await saved.promise;
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "invalid");
  device.push(audioFrame(tone(2)));
  device.push(END);
  await chatted.promise;
  device.close();
  await session;
});

test("a disconnect while the question is prepared settles every offer", { timeout: 5_000 }, async () => {
  const profile = createTasteProfile();
  const device = new AsyncQueue<string>();
  const offers = new AsyncQueue<{ proposal: unknown; settle: (result: PatternAskResult) => void }>();
  const started = deferred<void>();
  const release = deferred<{ pcm: Buffer; sampleRateHz: number }>();
  const session = acceptHouseSession({
    messages: device,
    offers,
    profile,
    send: () => undefined,
    transcribe: async () => "yes",
    complete: async () => ({ text: "no", calledModel: false, usedTokens: 0 }),
    speak: async () => {
      started.resolve();
      return release.promise;
    },
  });
  const first = deferred<PatternAskResult>();
  const second = deferred<PatternAskResult>();
  offers.push({ proposal: BOSSA, settle: first.resolve });
  await started.promise;
  offers.push({ proposal: BOSSA, settle: second.resolve });
  device.close();
  release.resolve({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 });
  const active = await first.promise;
  const queued = await second.promise;
  assert.equal(active.outcome, "unsaved");
  assert.equal(queued.outcome, "unsaved");
  if (active.outcome === "unsaved") assert.equal(active.reason, "silent");
  if (queued.outcome === "unsaved") assert.equal(queued.reason, "silent");
  await session;
  assert.deepEqual(await profile.list(), []);
});

test("speech that arrives while the question is prepared is a command, and the question waits", { timeout: 5_000 }, async () => {
  const profile = createTasteProfile();
  const device = new AsyncQueue<string>();
  const offers = new AsyncQueue<{ proposal: unknown; settle: (result: PatternAskResult) => void }>();
  const started = deferred<void>();
  const release = deferred<void>();
  const asked = deferred<string>();
  const commands: string[] = [];
  let questions = 0;
  const session = acceptHouseSession({
    messages: device,
    offers,
    profile,
    send: (frame) => {
      if (frame.type === "listening" && frame.answerId !== undefined) asked.resolve(frame.answerId);
    },
    transcribe: async () => "play some jazz",
    complete: async (command) => {
      commands.push(command);
      return { text: "Okay.", calledModel: false, usedTokens: 0 };
    },
    speak: async (text) => {
      if (text === QUESTION) {
        questions += 1;
        if (questions === 1) {
          started.resolve();
          await release.promise;
        }
      }
      return { pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 };
    },
  });
  const saved = deferred<PatternAskResult>();
  offers.push({ proposal: BOSSA, settle: saved.resolve });
  await started.promise;
  device.push(audioFrame(tone(2)));
  device.push(END);
  release.resolve();
  const answerId = await asked.promise;
  assert.deepEqual(commands, ["play some jazz"]);
  device.push(stamp(audioFrame(tone(2)), answerId));
  device.push(stamp(END, answerId));
  const result = await saved.promise;
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "declined");
  device.close();
  await session;
});

test("a pattern question waits while a station is playing", { timeout: 5_000 }, async () => {
  const profile = createTasteProfile();
  const device = new AsyncQueue<string>();
  const offers = new AsyncQueue<{ proposal: unknown; settle: (result: PatternAskResult) => void }>();
  const stationed = deferred<void>();
  const asked = deferred<string>();
  let turn = 0;
  const session = acceptHouseSession({
    messages: device,
    offers,
    profile,
    send: (frame) => {
      if (frame.type === "station") stationed.resolve();
      if (frame.type === "listening" && frame.answerId !== undefined) asked.resolve(frame.answerId);
    },
    transcribe: async () => "play jazz",
    complete: async () => {
      turn += 1;
      if (turn === 1) return { text: "On.", calledModel: false, usedTokens: 1, stationUrl: "https://example.com/jazz" };
      return { text: "Okay.", calledModel: false, usedTokens: 1 };
    },
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });
  device.push(audioFrame(tone(2)));
  device.push(END);
  await stationed.promise;
  const saved = deferred<PatternAskResult>();
  offers.push({ proposal: BOSSA, settle: saved.resolve });
  const early = await Promise.race([asked.promise.then(() => "asked"), delay(80).then(() => "waited")]);
  assert.equal(early, "waited");
  device.push(audioFrame(tone(2)));
  device.push(END);
  const answerId = await asked.promise;
  device.push(stamp(audioFrame(tone(2)), answerId));
  device.push(stamp(END, answerId));
  const result = await saved.promise;
  assert.equal(result.outcome, "unsaved");
  if (result.outcome === "unsaved") assert.equal(result.reason, "declined");
  device.close();
  await session;
});

test("the listen window includes the time the question takes to play", { timeout: 5_000 }, async () => {
  const profile = createTasteProfile();
  const device = new AsyncQueue<string>();
  const asked = deferred<string>();
  const saved = deferred<PatternAskResult>();
  const session = acceptHouseSession({
    messages: device,
    offers: once({ proposal: BOSSA, settle: saved.resolve }),
    profile,
    answerTimeoutMs: 40,
    send: (frame) => {
      if (frame.type === "listening" && frame.answerId !== undefined) asked.resolve(frame.answerId);
    },
    transcribe: async () => "yes",
    complete: async () => {
      throw new Error("the answer is not a chat turn");
    },
    speak: async () => ({ pcm: Buffer.alloc(12_800), sampleRateHz: 16_000 }),
  });
  const answerId = await asked.promise;
  await delay(100);
  device.push(stamp(audioFrame(tone(2)), answerId));
  device.push(stamp(END, answerId));
  const result = await saved.promise;
  assert.equal(result.outcome, "saved");
  device.close();
  await session;
});

test("a browser on loopback is not asked ahead of the paired radio", { timeout: 5_000 }, async () => {
  const profile = createTasteProfile();
  const server = await startHouseServer({
    host: "127.0.0.1",
    port: 0,
    pairingKey: "test-pairing-key",
    profile,
    transcribe: async () => "yes",
    complete: async () => {
      throw new Error("the answer is not a chat turn");
    },
    speak: async () => ({ pcm: Buffer.from([9, 1]), sampleRateHz: 16_000 }),
  });
  let radio: Awaited<ReturnType<typeof connectLocalHouse>> | undefined;
  let browser: WebSocket | undefined;
  try {
    const paired = await connectLocalHouse(server.url, "test-pairing-key");
    radio = paired;
    browser = new WebSocket(server.url, { origin: "http://127.0.0.1:1733" });
    const browserSocket = browser;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("browser hung")), 1_000);
      browserSocket.once("open", () => {
        clearTimeout(timer);
        resolve();
      });
      browserSocket.once("error", () => {
        clearTimeout(timer);
        reject(new Error("browser refused"));
      });
    });
    const radioText: string[] = [];
    const browserText: string[] = [];
    const heard = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("hung")), 2_000);
      paired.addEventListener("message", (event) => {
        void messageText(event.data).then((text) => {
          if (text === null) return;
          radioText.push(text);
          if (!text.includes('"type":"listening"')) return;
          clearTimeout(timer);
          resolve(text);
        });
      });
    });
    browserSocket.on("message", (data: unknown) => {
      browserText.push(typeof data === "string" ? data : Buffer.from(data as Buffer).toString("utf8"));
    });
    const resultPromise = server.offerPattern(BOSSA);
    const message = await heard;
    await delay(40);
    assert.equal(browserText.length, 0);
    const frame = JSON.parse(message) as { answerId?: string };
    paired.send(stamp(audioFrame(tone(2)), frame.answerId ?? ""));
    paired.send(stamp(END, frame.answerId ?? ""));
    const result = await resultPromise;
    assert.equal(result.outcome, "saved");
  } finally {
    radio?.close();
    browser?.close();
    await server.close();
  }
});

async function askOnSession(
  profile: ReturnType<typeof createTasteProfile>,
  answer: () => Promise<{ frames: string[]; transcript: string }>,
): Promise<{ result: PatternAskResult; transcripts: number }> {
  const device = new AsyncQueue<string>();
  const asked = deferred<string>();
  const saved = deferred<PatternAskResult>();
  let transcripts = 0;
  const session = acceptHouseSession({
    messages: device,
    offers: once({ proposal: BOSSA, settle: saved.resolve }),
    profile,
    send: (frame) => {
      if (frame.type === "listening" && frame.answerId !== undefined) asked.resolve(frame.answerId);
    },
    transcribe: async () => {
      transcripts += 1;
      return (await answer()).transcript;
    },
    complete: async () => {
      throw new Error("the answer is not a chat turn");
    },
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });
  const answerId = await asked.promise;
  const step = await answer();
  for (const frame of step.frames) device.push(stamp(frame, answerId));
  const result = await saved.promise;
  device.close();
  await session;
  return { result, transcripts };
}

async function messageText(data: unknown): Promise<string | null> {
  if (typeof data === "string") return data;
  if (data instanceof Blob) return data.text();
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  return null;
}

function once(offer: { proposal: unknown; settle: (result: PatternAskResult) => void }): AsyncIterable<{
  proposal: unknown;
  settle: (result: PatternAskResult) => void;
}> {
  return (async function* generate() {
    yield offer;
  })();
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
