import assert from "node:assert/strict";
import test from "node:test";

import { ADMIN } from "../src/admin/errors.ts";
import { EN } from "../src/messages.ts";
import type { SqlQuery } from "../src/memory/store.ts";
import { createMusicLog, notePlayedToEnd, recordSkip, recordTip, type MusicEvent, type MusicLog } from "../src/music/log.ts";
import {
  PROPOSAL_SQL,
  createPostgresTasteProposalStore,
  createTasteProposalStore,
  ensureTasteProposalSchema,
  nightlyDue,
  runNightlyTasteJob,
  startNightlyTasteJob,
  tasteProposalSchemaStatements,
  type NightlyTasteDeps,
  type TasteProposal,
  type TasteProposalStore,
} from "../src/music/nightly.ts";
import { openTasteProposals } from "../src/music/open.ts";
import { TASTE_SQL, createPostgresTasteProfile, createTasteProfile, type TasteProfile } from "../src/music/taste.ts";

const KEY = Buffer.alloc(32, 9);
const LOCAL_URL = "postgres://radio:secret-db@127.0.0.1:5432/radio_days";
const WHEN = new Date("2026-12-09T07:15:00.000Z");
const LATER = new Date("2026-12-09T07:16:00.000Z");
const NIGHT = new Date("2026-12-10T02:00:00.000Z");
const BEFORE_NIGHT = new Date("2026-12-10T01:59:00.000Z");

test("a finished song proposes taste patterns and saves nothing", async () => {
  const spoken: string[] = [];
  const { result, profile, proposals, log } = await runWith({ artist: "Kraftwerk", title: "Autobahn", spoken });
  assert.deepEqual(Object.keys(result), ["proposals"]);
  assert.deepEqual(spoken, []);
  assert.deepEqual(
    result.proposals.map(brief),
    [
      ["artist", "You like Kraftwerk"],
      ["similar_artists", "You like artists similar to Kraftwerk"],
      ["era", "You like music from the same time as Kraftwerk"],
      ["genre", "You like the same kind of music as Kraftwerk"],
    ],
  );
  for (const proposal of result.proposals) {
    assert.match(proposal.id, /^prop_[0-9a-f-]{36}$/);
    assert.equal(proposal.label, null);
  }
  assert.equal(JSON.stringify(result).includes("Autobahn"), false);
  assert.deepEqual(await profile.list(), []);
  assert.equal((await proposals.list()).length, 4);
  assert.equal(result.proposals.some((proposal) => proposal.dimension === "record_label"), false);

  const again = await runNightlyTasteJob(depsOf(profile, proposals, spoken, log));
  assert.deepEqual(again.proposals, []);
  assert.equal((await proposals.list()).length, 4);
  assert.deepEqual(spoken, []);
});

test("a skip, a request, or a tip proposes nothing, and an open play is proposed once it finishes", async () => {
  const log = createMusicLog({ now: () => WHEN });
  await recordSkip(log, { title: "Autobahn", artist: "Kraftwerk" }, "request", WHEN);
  await log.append({ kind: "request", origin: "request", subject: { title: "Blue", artist: "Joni Mitchell" }, at: WHEN });
  await recordTip(log, { title: "Remain in Light", artist: "Talking Heads" }, WHEN);
  await log.append({ kind: "play", origin: "request", subject: { title: "Innervisions", artist: "Stevie Wonder" }, at: WHEN });
  const profile = createTasteProfile();
  const proposals = createTasteProposalStore();
  const result = await runNightlyTasteJob({ log, profile: locked(profile), proposals, now: () => NIGHT });
  assert.deepEqual(result.proposals, []);
  const cursor = await proposals.cursor();
  const play = (await log.list()).find((event) => event.kind === "play");
  assert.ok(cursor);
  assert.ok(play);
  assert.notEqual(cursor.id, play.id);

  const ended = await notePlayedToEnd(log, { title: "Innervisions", artist: "Stevie Wonder" }, "request");
  assert.equal(ended.ok, true);
  const finished = await runNightlyTasteJob({ log, profile: locked(profile), proposals, now: () => NIGHT });
  assert.deepEqual(
    finished.proposals.map((proposal) => proposal.text),
    [
      "You like Stevie Wonder",
      "You like artists similar to Stevie Wonder",
      "You like music from the same time as Stevie Wonder",
      "You like the same kind of music as Stevie Wonder",
    ],
  );
  assert.equal(finished.proposals.some((proposal) => proposal.dimension === "record_label"), false);
  assert.deepEqual(await profile.list(), []);
});

test("the nightly job leaves statements the user wrote, and does not propose them again", async () => {
  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: "Autobahn", artist: "Kraftwerk" }, WHEN);
  await finish(log, { title: "Blue", artist: "Joni Mitchell" }, LATER);
  const profile = createTasteProfile();
  const built = await profile.sync(await log.list());
  const kraftwerk = built.find((statement) => statement.text === "You like Kraftwerk");
  assert.ok(kraftwerk);
  const edited = await profile.edit({ id: kraftwerk.id, text: "You like bossa nova", dimension: "genre" });
  assert.equal(edited.ok, true);
  const added = await profile.add({ text: "You like artists similar to Joni Mitchell", dimension: "similar_artists" });
  assert.equal(added.ok, true);
  const before = await profile.list();

  const proposals = createTasteProposalStore();
  const result = await runNightlyTasteJob({ log, profile: locked(profile), proposals, now: () => NIGHT });
  assert.deepEqual(await profile.list(), before);
  assert.equal(before.find((statement) => statement.id === kraftwerk.id)?.source, "user");
  assert.equal(before.find((statement) => statement.id === kraftwerk.id)?.text, "You like bossa nova");
  const texts = result.proposals.map((proposal) => proposal.text);
  assert.equal(texts.includes("You like Kraftwerk"), false);
  assert.equal(texts.includes("You like bossa nova"), false);
  assert.equal(texts.includes("You like artists similar to Joni Mitchell"), false);
  assert.equal(result.proposals.some((proposal) => proposal.basis === "like:kraftwerk"), false);
  assert.equal(texts.includes("You like artists similar to Kraftwerk"), true);
  assert.equal(texts.includes("You like Joni Mitchell"), false);
  assert.equal(texts.includes("You like music from the same time as Joni Mitchell"), true);
});

test("the nightly job does not propose a statement the user removed", async () => {
  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: "Autobahn", artist: "Kraftwerk" }, WHEN);
  const profile = createTasteProfile();
  const built = await profile.sync(await log.list());
  const kraftwerk = built[0];
  assert.ok(kraftwerk);
  const similar = await profile.add({ text: "You like artists similar to Kraftwerk", dimension: "similar_artists" });
  assert.equal(similar.ok, true);
  if (!similar.ok) return;
  assert.equal((await profile.remove({ id: kraftwerk.id })).ok, true);
  assert.equal((await profile.remove({ id: similar.statement.id })).ok, true);
  const before = await profile.list();

  const result = await runNightlyTasteJob({
    log,
    profile: locked(profile),
    proposals: createTasteProposalStore(),
    now: () => NIGHT,
  });
  assert.deepEqual(await profile.list(), before);
  const texts = result.proposals.map((proposal) => proposal.text);
  assert.equal(texts.includes("You like Kraftwerk"), false);
  assert.equal(texts.includes("You like artists similar to Kraftwerk"), false);
  assert.equal(result.proposals.some((proposal) => proposal.basis === "like:kraftwerk"), false);
  assert.equal(texts.includes("You like music from the same time as Kraftwerk"), true);
  assert.equal(texts.includes("You like the same kind of music as Kraftwerk"), true);
});

test("the nightly job reads only log rows added since its last run", async () => {
  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: "Autobahn", artist: "Kraftwerk" }, WHEN);
  const profile = createTasteProfile();
  const firstStore = createTasteProposalStore();
  const first = await runNightlyTasteJob({ log, profile: locked(profile), proposals: firstStore, now: () => NIGHT });
  assert.equal(first.proposals.length, 4);
  const cursor = await firstStore.cursor();
  assert.ok(cursor);

  const resumed = createTasteProposalStore({ cursor });
  const skipped = await runNightlyTasteJob({ log, profile: locked(profile), proposals: resumed, now: () => NIGHT });
  assert.deepEqual(skipped.proposals, []);
  assert.deepEqual(await resumed.list(), []);

  await finish(log, { title: "Blue", artist: "Joni Mitchell" }, LATER);
  const second = await runNightlyTasteJob({ log, profile: locked(profile), proposals: resumed, now: () => NIGHT });
  assert.deepEqual(second.proposals.map((proposal) => proposal.text).filter((text) => text.includes("Kraftwerk")), []);
  assert.equal(second.proposals.some((proposal) => proposal.text === "You like Joni Mitchell"), true);
  assert.equal(second.proposals.length, 4);
  assert.deepEqual(await profile.list(), []);
});

test("a play that is still going stays in front of the cursor until it finishes", async () => {
  const alone = createMusicLog({ now: () => WHEN });
  const startedAlone = await alone.append({ kind: "play", origin: "request", subject: { title: "Autobahn", artist: "Kraftwerk" }, at: WHEN });
  assert.equal(startedAlone.ok, true);
  const waiting = createTasteProposalStore();
  const held = await runNightlyTasteJob({
    log: alone,
    profile: locked(createTasteProfile()),
    proposals: waiting,
    now: () => NIGHT,
  });
  assert.deepEqual(held.proposals, []);
  assert.equal(await waiting.cursor(), null);
  const endedAlone = await notePlayedToEnd(alone, { title: "Autobahn", artist: "Kraftwerk" }, "request");
  assert.equal(endedAlone.ok, true);
  const later = await runNightlyTasteJob({
    log: alone,
    profile: locked(createTasteProfile()),
    proposals: waiting,
    now: () => NIGHT,
  });
  assert.equal(later.proposals.some((proposal) => proposal.text === "You like Kraftwerk"), true);

  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: "Autobahn", artist: "Kraftwerk" }, WHEN);
  const started = await log.append({ kind: "play", origin: "request", subject: { title: "Blue", artist: "Joni Mitchell" }, at: LATER });
  assert.equal(started.ok, true);
  const proposals = createTasteProposalStore();
  const profile = createTasteProfile();
  const first = await runNightlyTasteJob({ log, profile: locked(profile), proposals, now: () => NIGHT });
  assert.equal(first.proposals.some((proposal) => proposal.text === "You like Kraftwerk"), true);
  assert.equal(first.proposals.some((proposal) => proposal.text.includes("Joni")), false);
  const cursor = await proposals.cursor();
  const joni = (await log.list()).find((event) => event.subject.artist === "Joni Mitchell");
  const kraftwerk = (await log.list()).find((event) => event.kind === "play" && event.subject.artist === "Kraftwerk");
  assert.ok(cursor);
  assert.ok(joni);
  assert.ok(kraftwerk);
  assert.equal(cursor.id, kraftwerk.id);

  const ended = await notePlayedToEnd(log, { title: "Blue", artist: "Joni Mitchell" }, "request");
  assert.equal(ended.ok, true);
  const second = await runNightlyTasteJob({ log, profile: locked(profile), proposals, now: () => NIGHT });
  assert.equal(second.proposals.some((proposal) => proposal.text === "You like Joni Mitchell"), true);
  assert.equal(second.proposals.some((proposal) => proposal.text === "You like Kraftwerk"), false);
  assert.equal(second.proposals.some((proposal) => proposal.dimension === "record_label"), false);
});

test("a stale open play no longer holds the cursor and a later finished play is proposed once", async () => {
  const log = createMusicLog({ now: () => WHEN });
  const hour = 60 * 60 * 1000;
  await finish(log, { title: "Autobahn", artist: "Kraftwerk" }, WHEN);
  const started = await log.append({ kind: "play", origin: "request", subject: { title: "Blue", artist: "Joni Mitchell" }, at: new Date(WHEN.getTime() + hour) });
  assert.equal(started.ok, true);
  await finish(log, { title: "Vespertine", artist: "Björk" }, new Date(WHEN.getTime() + 2 * hour));
  const proposals = createTasteProposalStore();
  const profile = createTasteProfile();
  const night = new Date(WHEN.getTime() + 26 * hour);
  const first = await runNightlyTasteJob({ log, profile: locked(profile), proposals, now: () => night });
  assert.equal(first.proposals.some((proposal) => proposal.text === "You like Björk"), true);
  assert.equal(first.proposals.some((proposal) => proposal.text === "You like Joni Mitchell"), false);
  const cursor = await proposals.cursor();
  const joni = (await log.list()).find((event) => event.subject.artist === "Joni Mitchell");
  const bjork = (await log.list()).find((event) => event.kind === "play" && event.subject.artist === "Björk");
  assert.ok(cursor);
  assert.ok(joni);
  assert.ok(bjork);
  assert.equal(cursor.id, bjork.id);
  const second = await runNightlyTasteJob({ log, profile: locked(profile), proposals, now: () => night });
  assert.deepEqual(second.proposals, []);
  assert.equal((await proposals.list()).filter((proposal) => proposal.text === "You like Björk").length, 1);
});

test("a known indie label is proposed and a missing or major label proposes nothing", async () => {
  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: "Autobahn", artist: "Kraftwerk", label: "Kling Klang" }, WHEN);
  await finish(log, { title: "Blue", artist: "Joni Mitchell" }, LATER);
  await finish(log, { title: "Songs", artist: "Someone", label: "Sony/BMG" }, LATER);
  const result = await runNightlyTasteJob({
    log,
    profile: locked(createTasteProfile()),
    proposals: createTasteProposalStore(),
    now: () => NIGHT,
  });
  const labels = result.proposals.filter((proposal) => proposal.dimension === "record_label");
  assert.deepEqual(
    labels.map((proposal) => [proposal.label, proposal.text, proposal.basis]),
    [["Kling Klang", "You like artists on Kling Klang", "label:kling klang"]],
  );
  assert.equal(result.proposals.some((proposal) => proposal.text === "You like Joni Mitchell"), true);
  assert.equal(result.proposals.some((proposal) => proposal.text === "You like Someone"), true);
  assert.equal(result.proposals.some((proposal) => proposal.text.includes("Sony")), false);
  assert.equal(result.proposals.some((proposal) => proposal.text.includes("BMG")), false);
});

test("a secret in the log is not proposed and is not spoken", async () => {
  const spoken: string[] = [];
  const warned: string[] = [];
  const secret: MusicEvent = {
    id: "evt_secret",
    at: WHEN.toISOString(),
    kind: "play",
    origin: "request",
    subject: { title: "Night", artist: "secret-db" },
    liked: true,
  };
  const log: MusicLog = {
    async list() {
      return [secret];
    },
    async append() {
      return { ok: false, error: EN.musicRefused };
    },
    async notePlayedToEnd() {
      return { ok: false, error: EN.musicRefused };
    },
  };
  const profile = createTasteProfile({ secrets: ["secret-db"] });
  const result = await runNightlyTasteJob({
    log,
    profile: locked(profile),
    proposals: createTasteProposalStore({ secrets: ["secret-db"] }),
    secrets: ["secret-db"],
    now: () => NIGHT,
    speak: (line) => spoken.push(line),
    warn: (line) => warned.push(line),
  });
  assert.deepEqual(result.proposals, []);
  assert.equal(spoken.length, 0);
  assert.equal(warned.length, 0);
  assert.equal(JSON.stringify(result).includes("secret-db"), false);

  const heard = createMusicLog({ now: () => WHEN });
  await finish(heard, { title: "Autobahn", artist: "Kraftwerk" }, WHEN);
  const started = startNightlyTasteJob({
    log: heard,
    profile: locked(profile, async () => {
      throw new Error("db down secret-db You like Kraftwerk");
    }),
    proposals: createTasteProposalStore(),
    secrets: ["secret-db"],
    now: () => new Date("2026-12-10T03:00:00.000Z"),
    timeZone: "UTC",
    speak: (line) => spoken.push(line),
    warn: (line) => warned.push(line),
    schedule: () => ({ stop() {} }),
  });
  await started.ready;
  started.stop();
  assert.deepEqual(spoken, []);
  assert.deepEqual(warned, [EN.memoryFailed]);
});

test("the job runs once a night on the home server clock and says nothing", async () => {
  assert.equal(nightlyDue(BEFORE_NIGHT, null, "Europe/Stockholm"), false);
  assert.equal(nightlyDue(NIGHT, null, "Europe/Stockholm"), true);
  assert.equal(nightlyDue(new Date("2026-12-10T15:00:00.000Z"), NIGHT, "Europe/Stockholm"), false);
  assert.equal(nightlyDue(new Date("2026-12-11T02:00:00.000Z"), NIGHT, "Europe/Stockholm"), true);
  assert.equal(nightlyDue(new Date("2026-06-10T00:59:00.000Z"), null, "Europe/Stockholm"), false);
  assert.equal(nightlyDue(new Date("2026-06-10T01:00:00.000Z"), null, "Europe/Stockholm"), true);
  assert.equal(nightlyDue(new Date("2026-12-10T07:59:00.000Z"), null, "America/New_York"), false);
  assert.equal(nightlyDue(new Date("2026-12-10T08:00:00.000Z"), null, "America/New_York"), true);
  assert.equal(nightlyDue(new Date("2026-12-10T00:30:00.000Z"), new Date("2026-12-08T02:00:00.000Z"), "Europe/Stockholm"), true);
  assert.equal(nightlyDue(new Date("2026-12-10T00:30:00.000Z"), new Date("2026-12-09T02:00:00.000Z"), "Europe/Stockholm"), false);
  assert.equal(nightlyDue(NIGHT, null, "Not/AZone"), false);

  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: "Autobahn", artist: "Kraftwerk" }, WHEN);
  const proposals = createTasteProposalStore();
  const spoken: string[] = [];
  const clock = { at: BEFORE_NIGHT };
  let period = 0;
  const started = startNightlyTasteJob({
    log,
    profile: locked(createTasteProfile()),
    proposals,
    now: () => clock.at,
    timeZone: "Europe/Stockholm",
    speak: (line) => spoken.push(line),
    schedule: (ms) => {
      period = ms;
      return { stop() {} };
    },
  });
  assert.equal(await started.ready, "wait");
  assert.equal((await proposals.list()).length, 0);
  clock.at = NIGHT;
  assert.equal(await started.tick(), "ran");
  assert.equal((await proposals.list()).length, 4);
  clock.at = new Date("2026-12-10T15:00:00.000Z");
  assert.equal(await started.tick(), "wait");
  assert.equal((await proposals.list()).length, 4);
  await finish(log, { title: "Blue", artist: "Joni Mitchell" }, LATER);
  assert.equal(await started.tick(), "wait");
  assert.equal((await proposals.list()).some((proposal) => proposal.text === "You like Joni Mitchell"), false);
  clock.at = new Date("2026-12-11T02:00:00.000Z");
  assert.equal(await started.tick(), "ran");
  assert.equal((await proposals.list()).some((proposal) => proposal.text === "You like Joni Mitchell"), true);
  started.stop();
  assert.equal(period, 60_000);
  assert.deepEqual(spoken, []);
});

test("the first spelling is kept when the same artist is liked twice", async () => {
  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: "Autobahn", artist: "kraftwerk" }, WHEN);
  await finish(log, { title: "Radioactivity", artist: "Kraftwerk" }, LATER);
  const result = await runNightlyTasteJob({
    log,
    profile: locked(createTasteProfile()),
    proposals: createTasteProposalStore(),
    now: () => NIGHT,
  });
  const artists = result.proposals.filter((proposal) => proposal.dimension === "artist");
  assert.deepEqual(artists.map((proposal) => proposal.text), ["You like kraftwerk"]);
  assert.equal(result.proposals.length, 4);
});

test("a saved proposal is sealed on the local table and the cursor survives a restart", async () => {
  const table = createProposalTable();
  await ensureTasteProposalSchema(table.query);
  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: "Autobahn", artist: "Kraftwerk" }, WHEN);
  const profile = createTasteProfile();
  const opened = createPostgresTasteProposalStore(table.query, KEY, { secrets: ["secret-db"] });
  const first = await runNightlyTasteJob({
    log,
    profile: locked(profile),
    proposals: opened,
    secrets: ["secret-db"],
    now: () => NIGHT,
  });
  assert.equal(first.proposals.length, 4);
  assert.equal(table.statements.some((sql) => sql === PROPOSAL_SQL.insert), true);
  assert.equal(tasteProposalSchemaStatements().every((statement) => table.statements.includes(statement)), true);
  assertSealed(table.proposalRows);
  assert.equal(JSON.stringify(table.proposalRows).includes("Kraftwerk"), false);
  assert.equal(JSON.stringify(table.proposalRows).includes("secret-db"), false);
  assert.equal(table.statements.join("\n").includes("Kraftwerk"), false);

  const restarted = createPostgresTasteProposalStore(table.query, KEY);
  assert.deepEqual((await restarted.list()).map(brief), first.proposals.map(brief));
  assert.equal((await restarted.cursor())?.id, (await log.list()).at(-1)?.id);
  const second = await runNightlyTasteJob({ log, profile: locked(profile), proposals: restarted, now: () => NIGHT });
  assert.deepEqual(second.proposals, []);
  assert.equal((await restarted.list()).length, 4);
  assert.deepEqual(await profile.list(), []);
});

test("a removed statement stays removed when proposals are stored in postgres", async () => {
  const taste = createTasteTable();
  const profile = createPostgresTasteProfile(taste.query, KEY);
  const added = await profile.add({ text: "You like Kraftwerk", dimension: "artist" });
  assert.equal(added.ok, true);
  if (!added.ok) return;
  assert.equal((await profile.remove({ id: added.statement.id })).ok, true);
  const snapshot = JSON.stringify(taste.rows);
  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: "Autobahn", artist: "Kraftwerk" }, WHEN);
  const result = await runNightlyTasteJob({
    log,
    profile: locked(profile),
    proposals: createTasteProposalStore(),
    now: () => NIGHT,
  });
  assert.equal(JSON.stringify(taste.rows), snapshot);
  assert.deepEqual(await profile.list(), []);
  assert.equal(result.proposals.some((proposal) => proposal.text === "You like Kraftwerk"), false);
  assert.equal(result.proposals.some((proposal) => proposal.dimension === "era"), true);
});

test("proposal storage stays on the local database and a failure keeps the secret out", async () => {
  let connections = 0;
  const connect = (): SqlQuery => {
    connections += 1;
    return async () => ({ rows: [], rowCount: 0 });
  };
  const env = {
    RADIO_DAYS_DATABASE_URL: LOCAL_URL,
    RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64"),
  };
  assert.equal(await openTasteProposals({ RADIO_DAYS_ADMIN_DATA_KEY: env.RADIO_DAYS_ADMIN_DATA_KEY }, connect), null);
  assert.equal(connections, 0);
  await assert.rejects(
    () => openTasteProposals({ ...env, RADIO_DAYS_DATABASE_URL: "postgres://radio:secret-db@8.8.8.8:5432/radio_days" }, connect),
    (error: unknown) => error instanceof Error && error.message === EN.memoryRemote && !error.message.includes("secret-db"),
  );
  await assert.rejects(() => openTasteProposals({ RADIO_DAYS_DATABASE_URL: LOCAL_URL }, connect), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, ADMIN.dataKey);
    return true;
  });
  assert.equal(connections, 0);

  const failing: SqlQuery = async (_sql, params) => {
    throw new Error(`db down ${params.join(" ")} You like Kraftwerk secret-db`);
  };
  const broken = createPostgresTasteProposalStore(failing, KEY, { secrets: ["secret-db"] });
  await assert.rejects(() => broken.list(), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, EN.memoryFailed);
    const detail = `${error.message}\n${error.stack ?? ""}`;
    assert.equal(detail.includes("Kraftwerk"), false);
    assert.equal(detail.includes("secret-db"), false);
    assert.equal(detail.includes("db down"), false);
    return true;
  });

  const schema = tasteProposalSchemaStatements().join("\n");
  assert.match(schema, /taste_proposal/);
  assert.match(schema, /taste_nightly/);
  assert.equal(schema.includes("Kraftwerk"), false);
  assert.equal(schema.includes("You like"), false);
});

test("the nightly job stores a new release and a station that fit the taste", async () => {
  const spoken: string[] = [];
  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: "Autobahn", artist: "Kraftwerk" }, WHEN);
  const profile = createTasteProfile();
  await profile.sync(await log.list());
  const proposals = createTasteProposalStore();
  const queries: string[] = [];
  const result = await runNightlyTasteJob({
    log,
    profile,
    proposals,
    now: () => NIGHT,
    secrets: [],
    speak: (line) => spoken.push(line),
    watch: {
      session: {
        async search(query: string) {
          queries.push(query);
          if (query === "Kraftwerk new release") {
            return {
              ok: true,
              hits: [{ title: "Kraftwerk - Computer World (2026)", content: "A page.", url: "https://example.com/k" }],
            };
          }
          if (query.endsWith("web radio")) {
            return { ok: true, hits: [{ title: "NTS", content: "Live.", url: "https://streams.example/nts" }] };
          }
          return { ok: true, hits: [] };
        },
      },
      fetchImpl: async () =>
        new Response(Buffer.from([0xff, 0xfb, 0x90, 0x00]), {
          status: 200,
          headers: { "content-type": "audio/mpeg", "icy-name": "NTS" },
        }),
      lookupHost: async () => ["203.0.113.10"],
    },
  });
  assert.equal(queries.includes("Kraftwerk new release"), true);
  assert.equal(queries.some((query) => query.endsWith("web radio")), true);
  const tips = (await log.list()).filter((event) => event.kind === "tip");
  assert.equal(
    tips.some((event) => event.subject.title === "Computer World" && event.subject.artist === "Kraftwerk"),
    true,
  );
  assert.equal(tips.some((event) => event.subject.title === "NTS"), true);
  assert.deepEqual(spoken, []);
  assert.ok(result.proposals.length > 0);
});

test("a failed nightly search still keeps the taste proposals", async () => {
  const spoken: string[] = [];
  const { profile, proposals, log } = await runWith({ artist: "Kraftwerk", title: "Autobahn", spoken });
  await profile.sync(await log.list());
  const again = await runNightlyTasteJob({
    ...depsOf(profile, proposals, spoken, log),
    watch: {
      session: {
        async search() {
          return { ok: false, reason: "remote" };
        },
      },
      fetchImpl: async () => {
        throw new Error("no fetch");
      },
    },
  });
  assert.deepEqual(again.proposals, []);
  assert.deepEqual(spoken, []);
  assert.equal((await log.list()).some((event) => event.kind === "tip"), false);
});

function brief(proposal: TasteProposal): [TasteProposal["dimension"], string] {
  return [proposal.dimension, proposal.text];
}

function locked(profile: TasteProfile, accepts: TasteProfile["acceptsProposal"] = (input) => profile.acceptsProposal(input)): TasteProfile {
  return {
    list: () => profile.list(),
    cues: () => profile.cues(),
    tombstones: () => profile.tombstones(),
    acceptsProposal: accepts,
    considerProposal: (input) => profile.considerProposal(input),
    confirmProposal: (input) => profile.confirmProposal(input),
    add: async () => {
      throw new Error("add");
    },
    edit: async () => {
      throw new Error("edit");
    },
    remove: async () => {
      throw new Error("remove");
    },
    sync: async () => {
      throw new Error("sync");
    },
  };
}

async function runWith(input: { artist: string; title: string; spoken: string[] }): Promise<{
  result: { proposals: TasteProposal[] };
  profile: TasteProfile;
  proposals: TasteProposalStore;
  log: MusicLog;
}> {
  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: input.title, artist: input.artist }, WHEN);
  const profile = createTasteProfile();
  const proposals = createTasteProposalStore();
  const result = await runNightlyTasteJob(depsOf(profile, proposals, input.spoken, log));
  return { result, profile, proposals, log };
}

function depsOf(profile: TasteProfile, proposals: TasteProposalStore, spoken: string[], log = createMusicLog()): NightlyTasteDeps {
  return {
    log,
    profile: locked(profile),
    proposals,
    now: () => NIGHT,
    speak: (line) => spoken.push(line),
  };
}

async function finish(log: MusicLog, subject: { title: string; artist: string; label?: string }, at: Date): Promise<void> {
  const started = await log.append({ kind: "play", origin: "request", subject: subject, at: at });
  assert.equal(started.ok, true);
  const ended = await notePlayedToEnd(log, subject, "request");
  assert.equal(ended.ok, true);
}

type TasteRow = {
  seq: number | string;
  id: string;
  source: string;
  dimension: string;
  dismissed: boolean;
  sealed: string;
};

function createTasteTable(): { query: SqlQuery; rows: TasteRow[] } {
  const rows: TasteRow[] = [];
  let seq = 0;
  const query: SqlQuery = async (sql, params) => {
    if (sql.startsWith("CREATE") || sql.startsWith("ALTER")) return { rows: [], rowCount: 0 };
    if (sql === TASTE_SQL.delete) {
      const index = rows.findIndex((row) => row.id === params[0]);
      if (index < 0) return { rows: [], rowCount: 0 };
      rows.splice(index, 1);
      return { rows: [], rowCount: 1 };
    }
    if (sql === TASTE_SQL.update) {
      const row = rows.find((item) => item.id === params[0]);
      if (row === undefined) return { rows: [], rowCount: 0 };
      row.source = String(params[1]);
      row.dimension = String(params[2]);
      row.dismissed = params[3] === true;
      row.sealed = String(params[4]);
      return { rows: [], rowCount: 1 };
    }
    if (sql === TASTE_SQL.insert) {
      seq += 1;
      rows.push({
        seq,
        id: String(params[0]),
        source: String(params[1]),
        dimension: String(params[2]),
        dismissed: params[3] === true,
        sealed: String(params[4]),
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql === TASTE_SQL.list) return { rows: rows.map((row) => ({ ...row })), rowCount: rows.length };
    throw new Error("unexpected taste sql");
  };
  return { query, rows };
}

type ProposalRow = { seq: number; id: string; dimension: string; sealed: string };
type NightlyRow = { id: string; ranAt: string | null; cursorAt: string | null; cursorId: string | null };

function createProposalTable(): { query: SqlQuery; statements: string[]; proposalRows: ProposalRow[] } {
  const proposalRows: ProposalRow[] = [];
  const statements: string[] = [];
  let nightly: NightlyRow | null = null;
  let seq = 0;
  const query: SqlQuery = async (sql, params) => {
    statements.push(sql);
    if (sql.startsWith("CREATE")) return { rows: [], rowCount: 0 };
    if (sql === PROPOSAL_SQL.insert) {
      seq += 1;
      proposalRows.push({ seq, id: String(params[0]), dimension: String(params[1]), sealed: String(params[2]) });
      return { rows: [], rowCount: 1 };
    }
    if (sql === PROPOSAL_SQL.list) return { rows: proposalRows.map((row) => ({ ...row })), rowCount: proposalRows.length };
    if (sql === PROPOSAL_SQL.readNightly) {
      if (nightly === null || nightly.id !== params[0]) return { rows: [], rowCount: 0 };
      return { rows: [{ ran_at: nightly.ranAt, cursor_at: nightly.cursorAt, cursor_id: nightly.cursorId }], rowCount: 1 };
    }
    if (sql === PROPOSAL_SQL.insertNightly) {
      nightly = { id: String(params[0]), ranAt: textOrNull(params[1]), cursorAt: textOrNull(params[2]), cursorId: textOrNull(params[3]) };
      return { rows: [], rowCount: 1 };
    }
    if (sql === PROPOSAL_SQL.updateNightly) {
      if (nightly === null) return { rows: [], rowCount: 0 };
      nightly = { id: String(params[0]), ranAt: textOrNull(params[1]), cursorAt: textOrNull(params[2]), cursorId: textOrNull(params[3]) };
      return { rows: [], rowCount: 1 };
    }
    throw new Error("unexpected proposal sql");
  };
  return { query, statements, proposalRows };
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function assertSealed(rows: readonly ProposalRow[]): void {
  for (const row of rows) {
    const bytes = Buffer.from(row.sealed, "base64");
    assert.equal(bytes.includes(Buffer.from("Kraftwerk")), false);
    assert.equal(bytes.includes(Buffer.from("You like")), false);
    assert.equal(bytes.includes(Buffer.from("secret-db")), false);
  }
}
