import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { sealBytes } from "../src/admin/crypto.ts";
import { ADMIN } from "../src/admin/errors.ts";
import { resolveConfig } from "../src/config.ts";
import { EN } from "../src/messages.ts";
import type { SqlQuery } from "../src/memory/store.ts";
import {
  MUSIC_SQL,
  createMusicLog,
  createPostgresMusicLog,
  musicLogSchemaStatements,
  notePlayedToEnd,
  noteRequestedPlay,
  recordSkip,
  recordTip,
  type MusicEvent,
} from "../src/music/log.ts";
import { openMusicLog } from "../src/music/open.ts";
import { houseCompleter } from "../src/reply.ts";
import { scriptedHear } from "./heard-script.ts";
import { replyTo } from "./spoken.ts";

const KEY = Buffer.alloc(32, 9);
const LOCAL_URL = "postgres://radio:secret-db@127.0.0.1:5432/radio_days";
const WHEN = new Date("2026-12-09T07:15:00.000Z");
const LATER = new Date("2026-12-09T07:16:00.000Z");
const config = resolveConfig("default");
const STREAM = "https://streams.example/p1";
const PHRASE = "zebra-marzipan-phrase";

const searchEnv = {
  RADIO_DAYS_PROVIDER_BASE_URL: "http://127.0.0.1:11434/v1",
  RADIO_DAYS_MODEL: "local-model",
  RADIO_DAYS_API_KEY: "fake-key",
  RADIO_DAYS_SEARCH_URL: "http://127.0.0.1:8080",
  RADIO_DAYS_SEARCH_TOKEN: "search-token",
};

const publicLookup = async (): Promise<readonly string[]> => ["203.0.113.10"];

test("each play, skip, request, and tip is a row with the time and what it was about", async () => {
  const log = createMusicLog();
  const played = await log.append({ kind: "play", origin: "request", subject: { title: "Autobahn", artist: "Kraftwerk" }, at: WHEN });
  const skipped = await recordSkip(log, { title: "Autobahn", artist: "Kraftwerk" }, "tip", LATER);
  const asked = await log.append({ kind: "request", origin: "request", subject: { title: "P1", artist: "" }, at: WHEN });
  const tipped = await recordTip(log, { title: "Innervisions", artist: "Stevie Wonder" }, LATER);
  assert.equal(played.ok, true);
  assert.equal(skipped.ok, true);
  assert.equal(asked.ok, true);
  assert.equal(tipped.ok, true);

  const events = await log.list();
  assert.deepEqual(
    events.map((event) => ({ kind: event.kind, origin: event.origin, at: event.at, subject: event.subject })),
    [
      { kind: "play", origin: "request", at: WHEN.toISOString(), subject: { title: "Autobahn", artist: "Kraftwerk" } },
      { kind: "request", origin: "request", at: WHEN.toISOString(), subject: { title: "P1", artist: "" } },
      { kind: "skip", origin: "tip", at: LATER.toISOString(), subject: { title: "Autobahn", artist: "Kraftwerk" } },
      { kind: "tip", origin: "tip", at: LATER.toISOString(), subject: { title: "Innervisions", artist: "Stevie Wonder" } },
    ],
  );
  assert.equal(new Set(events.map((event) => event.id)).size, 4);
  for (const event of events) assert.match(event.id, /^evt_/);
});

test("a play or a skip records whether the user asked for it or it came from a tip", async () => {
  const log = createMusicLog({ now: () => WHEN });
  await log.append({ kind: "play", origin: "request", subject: { title: "Autobahn", artist: "Kraftwerk" } });
  await log.append({ kind: "play", origin: "tip", subject: { title: "Innervisions", artist: "Stevie Wonder" } });
  await recordSkip(log, { title: "Autobahn", artist: "Kraftwerk" }, "request");
  await recordSkip(log, { title: "Innervisions", artist: "Stevie Wonder" }, "tip");
  const events = await log.list();
  assert.deepEqual(
    events.map((event) => [event.kind, event.origin, event.subject.title]),
    [
      ["play", "request", "Autobahn"],
      ["play", "tip", "Innervisions"],
      ["skip", "request", "Autobahn"],
      ["skip", "tip", "Innervisions"],
    ],
  );
});

test("a song that played to the end is marked liked on its play", async () => {
  const log = createMusicLog({ now: () => WHEN });
  const started = await log.append({ kind: "play", origin: "request", subject: { title: "Autobahn", artist: "Kraftwerk" }, at: WHEN });
  assert.equal(started.ok, true);
  if (!started.ok) return;
  assert.equal(started.event.liked, false);
  assert.equal(started.event.kind, "play");

  const finished = await notePlayedToEnd(log, { title: "Autobahn", artist: "Kraftwerk" }, "request");
  assert.equal(finished.ok, true);
  if (!finished.ok) return;
  assert.equal(finished.event.liked, true);
  assert.equal(finished.event.id, started.event.id);
  assert.equal(finished.event.kind, "play");
  assert.equal(finished.event.origin, "request");
  assert.equal(finished.event.at, WHEN.toISOString());
  assert.deepEqual(finished.event.subject, { title: "Autobahn", artist: "Kraftwerk" });

  const again = await notePlayedToEnd(log, { title: " Autobahn ", artist: " Kraftwerk " }, "request");
  assert.equal(again.ok, true);
  if (again.ok) assert.equal(again.event.id, started.event.id);
  const events = await log.list();
  assert.equal(events.length, 1);
  assert.equal(events[0]?.liked, true);
  assert.equal(events[0]?.kind, "play");
});

test("a skipped song is not marked liked", async () => {
  const log = createMusicLog({ now: () => WHEN });
  await log.append({ kind: "play", origin: "request", subject: { title: "Autobahn", artist: "Kraftwerk" }, at: WHEN });
  const skipped = await recordSkip(log, { title: "Autobahn", artist: "Kraftwerk" }, "request", LATER);
  assert.equal(skipped.ok, true);
  if (skipped.ok) assert.equal(skipped.event.liked, false);
  const finished = await notePlayedToEnd(log, { title: "Autobahn", artist: "Kraftwerk" }, "request");
  assert.equal(finished.ok, false);
  if (!finished.ok) assert.equal(finished.error, EN.musicRefused);
  const events = await log.list();
  assert.equal(events.length, 2);
  assert.equal(events.every((event) => event.liked === false), true);

  await log.append({ kind: "play", origin: "tip", subject: { title: "Blue", artist: "Joni Mitchell" }, at: WHEN });
  await recordSkip(log, { title: "Blue", artist: "Someone Else" }, "tip", LATER);
  const otherArtist = await notePlayedToEnd(log, { title: "Blue", artist: "Joni Mitchell" }, "tip");
  assert.equal(otherArtist.ok, true);
  if (otherArtist.ok) assert.equal(otherArtist.event.liked, true);
  const plays = (await log.list()).filter((event) => event.kind === "play");
  assert.equal(plays.find((event) => event.subject.title === "Autobahn")?.liked, false);
  assert.equal(plays.find((event) => event.subject.artist === "Joni Mitchell")?.liked, true);
});

test("a song the user asked for and a song from a tip are liked the same way", async () => {
  const log = createMusicLog({ now: () => WHEN });
  await log.append({ kind: "play", origin: "request", subject: { title: "Autobahn", artist: "Kraftwerk" }, at: WHEN });
  await log.append({ kind: "play", origin: "tip", subject: { title: "Innervisions", artist: "Stevie Wonder" }, at: WHEN });
  await log.append({ kind: "play", origin: "request", subject: { title: "Blue", artist: "Joni Mitchell" }, at: WHEN });
  await log.append({ kind: "play", origin: "tip", subject: { title: "Blue", artist: "Joni Mitchell" }, at: WHEN });
  await recordSkip(log, { title: "Blue", artist: "Joni Mitchell" }, "request", LATER);
  await recordSkip(log, { title: "Blue", artist: "Joni Mitchell" }, "tip", LATER);

  const asked = await notePlayedToEnd(log, { title: "Autobahn", artist: "Kraftwerk" }, "request");
  const tipped = await notePlayedToEnd(log, { title: "Innervisions", artist: "Stevie Wonder" }, "tip");
  assert.equal(asked.ok, true);
  assert.equal(tipped.ok, true);
  if (asked.ok) assert.equal(asked.event.liked, true);
  if (tipped.ok) assert.equal(tipped.event.liked, true);
  const skippedAsk = await notePlayedToEnd(log, { title: "Blue", artist: "Joni Mitchell" }, "request");
  const skippedTip = await notePlayedToEnd(log, { title: "Blue", artist: "Joni Mitchell" }, "tip");
  assert.equal(skippedAsk.ok, false);
  assert.equal(skippedTip.ok, false);
  const wrongOrigin = await notePlayedToEnd(log, { title: "Autobahn", artist: "Kraftwerk" }, "tip");
  assert.equal(wrongOrigin.ok, false);

  const liked = (await log.list()).filter((event) => event.liked).map((event) => [event.kind, event.origin, event.subject.title]);
  assert.deepEqual(liked, [
    ["play", "request", "Autobahn"],
    ["play", "tip", "Innervisions"],
  ]);
});

test("a later play of a skipped song can be liked, and a skip does not clear a finished song", async () => {
  const log = createMusicLog({ now: () => WHEN });
  const later = new Date("2026-12-09T07:17:00.000Z");
  const after = new Date("2026-12-09T07:18:00.000Z");
  await log.append({ kind: "play", origin: "tip", subject: { title: "Autobahn", artist: "Kraftwerk" }, at: WHEN });
  await recordSkip(log, { title: "Autobahn", artist: "Kraftwerk" }, "tip", LATER);
  await log.append({ kind: "play", origin: "tip", subject: { title: "Autobahn", artist: "Kraftwerk" }, at: later });
  const finished = await notePlayedToEnd(log, { title: "Autobahn", artist: "Kraftwerk" }, "tip");
  assert.equal(finished.ok, true);
  await recordSkip(log, { title: "Autobahn", artist: "Kraftwerk" }, "tip", after);
  const plays = (await log.list()).filter((event) => event.kind === "play");
  assert.equal(plays[0]?.liked, false);
  assert.equal(plays[1]?.liked, true);
  assert.equal(plays.length, 2);
});

test("a request, a tip, and a play that has only started are not liked", async () => {
  const log = createMusicLog({ now: () => WHEN });
  await log.append({ kind: "request", origin: "request", subject: { title: "Autobahn", artist: "Kraftwerk" }, at: WHEN });
  await recordTip(log, { title: "Innervisions", artist: "Stevie Wonder" }, WHEN);
  await log.append({ kind: "play", origin: "request", subject: { title: "Blue", artist: "Joni Mitchell" }, at: WHEN });
  const asked = await notePlayedToEnd(log, { title: "Autobahn", artist: "Kraftwerk" }, "request");
  const tipped = await notePlayedToEnd(log, { title: "Innervisions", artist: "Stevie Wonder" }, "tip");
  assert.equal(asked.ok, false);
  assert.equal(tipped.ok, false);
  const events = await log.list();
  assert.equal(events.every((event) => event.liked === false), true);
});

test("a finish with nothing playing, a secret, or an extra field is refused", async () => {
  const log = createMusicLog({ now: () => WHEN, secrets: ["secret-db"] });
  const missing = await notePlayedToEnd(log, { title: "Autobahn", artist: "Kraftwerk" }, "request");
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.error, EN.musicRefused);

  await log.append({ kind: "play", origin: "request", subject: { title: "Autobahn", artist: "Kraftwerk" }, at: WHEN });
  const leaked = await notePlayedToEnd(log, { title: "secret-db", artist: "Kraftwerk" }, "request");
  assert.equal(leaked.ok, false);
  if (!leaked.ok) {
    assert.equal(leaked.error, EN.musicRefused);
    assert.equal(leaked.error.includes("secret-db"), false);
  }
  const extra = await log.notePlayedToEnd({
    subject: { title: "Autobahn", artist: "Kraftwerk" },
    origin: "request",
    liked: true,
  });
  assert.equal(extra.ok, false);
  const smuggled = await log.append({
    kind: "play",
    origin: "request",
    subject: { title: "Blue", artist: "Joni Mitchell" },
    at: WHEN,
    liked: true,
  });
  assert.equal(smuggled.ok, false);
  const events = await log.list();
  assert.equal(events.length, 1);
  assert.equal(events[0]?.liked, false);
  assert.equal(JSON.stringify(events).includes("secret-db"), false);
});

test("a long name is clipped and a stream address is left out", async () => {
  const log = createMusicLog({ now: () => WHEN });
  const long = `P1 ${"N".repeat(100)}`;
  await noteRequestedPlay(log, { title: long, artist: "https://user:secret-db@evil.example/live" });
  const events = await log.list();
  assert.equal(events.length, 2);
  assert.equal(events[0]?.subject.title.length, 80);
  assert.equal(events[0]?.subject.artist, "");
  assert.equal(events[1]?.subject.artist, "");
  const stored = JSON.stringify(events);
  assert.equal(stored.includes(long), false);
  assert.equal(stored.includes("secret-db"), false);
  assert.equal(stored.includes("https://"), false);
});

test("a request is not stored as a tip, and a tip is not stored as a request", async () => {
  const log = createMusicLog();
  const asTip = await log.append({
    kind: "request",
    origin: "tip",
    subject: { title: "Autobahn", artist: "Kraftwerk" },
    at: WHEN,
  });
  const asRequest = await log.append({
    kind: "tip",
    origin: "request",
    subject: { title: "Innervisions", artist: "Stevie Wonder" },
    at: WHEN,
  });
  assert.equal(asTip.ok, false);
  assert.equal(asRequest.ok, false);
  if (!asTip.ok) assert.equal(asTip.error, EN.musicRefused);
  if (!asRequest.ok) assert.equal(asRequest.error, EN.musicRefused);
  assert.deepEqual(await log.list(), []);
});

test("raw audio, conversation text, and a secret are not stored", async () => {
  const log = createMusicLog({ secrets: ["secret-db"] });
  const pcm = Buffer.alloc(48, 7).toString("base64");
  const said = "the user said play jazz right now please";
  const refused = [
    {
      kind: "play",
      origin: "request",
      subject: { title: "Jazz", artist: "P1", audio: pcm },
      transcript: said,
      utterance: said,
      audio: pcm,
    },
    { kind: "play", origin: "request", subject: { title: `line one\n${said}`, artist: "" }, at: WHEN },
    { kind: "play", origin: "request", subject: { title: "data:audio/wav;base64,AAAA", artist: "" }, at: WHEN },
    { kind: "play", origin: "request", subject: { title: "https://user:secret-db@evil.example/live", artist: "" }, at: WHEN },
    { kind: "play", origin: "request", subject: { title: "Bearer secret-db-token", artist: "" }, at: WHEN },
    { kind: "play", origin: "request", subject: { title: "secret-db", artist: "Kraftwerk" }, at: WHEN },
    { kind: "play", origin: "request", subject: { title: "B".repeat(81), artist: "" }, at: WHEN },
    { kind: "play", origin: "request", subject: { title: "   ", artist: "" }, at: WHEN },
    { kind: "play", origin: "request", subject: { title: "Jazz", artist: "" }, at: said },
    { kind: "play", subject: { title: "Jazz", artist: "" }, at: WHEN },
  ];
  for (const input of refused) {
    const saved = await log.append(input);
    assert.equal(saved.ok, false);
    if (!saved.ok) {
      assert.equal(saved.error, EN.musicRefused);
      assert.equal(saved.error.includes(said), false);
      assert.equal(saved.error.includes("secret-db"), false);
      assert.equal(saved.error.includes(pcm), false);
    }
  }
  const kept = await log.append({ kind: "play", origin: "request", subject: { title: "A".repeat(80), artist: "Björk" }, at: WHEN });
  assert.equal(kept.ok, true);
  const events = await log.list();
  assert.equal(events.length, 1);
  const stored = JSON.stringify(events);
  assert.equal(stored.includes(said), false);
  assert.equal(stored.includes(pcm), false);
  assert.equal(stored.includes("secret-db"), false);
  assert.equal(stored.includes("data:audio"), false);
  assert.equal(stored.includes("https://"), false);
  assert.equal(events[0]?.subject.artist, "Björk");
  assert.equal(events[0]?.subject.title.length, 80);
});

test("the music log stays on the local database and a remote database is not contacted", async () => {
  let connections = 0;
  const connect = (): SqlQuery => {
    connections += 1;
    return async () => ({ rows: [], rowCount: 0 });
  };
  const env = {
    RADIO_DAYS_DATABASE_URL: LOCAL_URL,
    RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64"),
  };
  assert.equal(await openMusicLog({ RADIO_DAYS_ADMIN_DATA_KEY: env.RADIO_DAYS_ADMIN_DATA_KEY }, connect), null);
  assert.equal(connections, 0);

  await assert.rejects(
    () => openMusicLog({ ...env, RADIO_DAYS_DATABASE_URL: "postgres://radio:secret-db@8.8.8.8:5432/radio_days" }, connect),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, EN.memoryRemote);
      assert.equal(error.message.includes("secret-db"), false);
      return true;
    },
  );
  await assert.rejects(
    () => openMusicLog({ ...env, RADIO_DAYS_DATABASE_URL: "postgres://radio:secret-db@db.example.com/radio_days" }, connect),
    (error: unknown) => error instanceof Error && error.message === EN.memoryRemote,
  );
  await assert.rejects(
    () =>
      openMusicLog({ ...env, RADIO_DAYS_DATABASE_URL: "postgres://radio:secret-db@radio-days.local/radio_days" }, connect, async () => [
        "8.8.8.8",
      ]),
    (error: unknown) => error instanceof Error && error.message === EN.memoryRemote,
  );
  await assert.rejects(() => openMusicLog({ RADIO_DAYS_DATABASE_URL: LOCAL_URL }, connect), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, ADMIN.dataKey);
    return true;
  });
  assert.equal(connections, 0);

  const schema = musicLogSchemaStatements().join("\n");
  assert.match(schema, /music_event/);
  assert.match(schema, /'play'/);
  assert.match(schema, /'skip'/);
  assert.match(schema, /'request'/);
  assert.match(schema, /'tip'/);
  assert.equal(schema.includes("'liked'"), false);
  assert.match(schema, /liked boolean NOT NULL DEFAULT false/);
  assert.equal(schema.includes("Autobahn"), false);
  assert.equal(schema.includes("audio"), false);
});

test("a saved music event is sealed on the local table and a database error keeps no song text", async () => {
  const table = createTable();
  const env = {
    RADIO_DAYS_DATABASE_URL: LOCAL_URL,
    RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64"),
  };
  const opened = await openMusicLog(env, () => table.query, undefined, { now: () => WHEN });
  assert.ok(opened);
  const saved = await opened.append({ kind: "play", origin: "tip", subject: { title: "Autobahn", artist: "Kraftwerk" }, at: WHEN });
  assert.equal(saved.ok, true);
  const leaked = await opened.append({ kind: "play", origin: "request", subject: { title: "secret-db", artist: "Kraftwerk" }, at: WHEN });
  assert.equal(leaked.ok, false);
  if (!leaked.ok) assert.equal(leaked.error, EN.musicRefused);
  const listed = await opened.list();
  assert.deepEqual(listed.map(view), [{ kind: "play", origin: "tip", at: WHEN.toISOString(), subject: { title: "Autobahn", artist: "Kraftwerk" } }]);
  assert.equal(table.statements.some((sql) => sql === MUSIC_SQL.insert), true);
  assert.equal(table.statements.some((sql) => sql === MUSIC_SQL.list), true);
  assert.equal(musicLogSchemaStatements().every((statement) => table.statements.includes(statement)), true);
  const stored = JSON.stringify(table.rows);
  assert.equal(stored.includes("Autobahn"), false);
  assert.equal(stored.includes("Kraftwerk"), false);
  assert.equal(stored.includes("secret-db"), false);
  assert.equal(table.statements.join("\n").includes("Autobahn"), false);
  for (const row of table.rows) {
    assert.equal(Buffer.from(row.sealed, "base64").includes(Buffer.from("Autobahn")), false);
    assert.equal(Buffer.from(row.sealed, "base64").includes(Buffer.from("Kraftwerk")), false);
  }

  const hidden = sealBytes(Buffer.from(JSON.stringify({ title: "Jazz", artist: "", audio: "pcm-bytes" }), "utf8"), KEY).toString("base64");
  table.rows.push({
    seq: 50,
    id: "evt_hidden",
    kind: "play",
    origin: "request",
    at: WHEN.toISOString(),
    sealed: hidden,
  });
  table.rows.push({
    seq: 51,
    id: "evt_bad",
    kind: "liked",
    origin: "request",
    at: WHEN.toISOString(),
    sealed: table.rows[0]?.sealed ?? "",
  });
  const visible = JSON.stringify(await opened.list());
  assert.equal(visible.includes("pcm-bytes"), false);
  assert.equal(visible.includes("evt_hidden"), false);
  assert.equal(visible.includes("evt_bad"), false);
  const listedKinds = JSON.parse(visible) as { kind: string }[];
  assert.equal(listedKinds.some((event) => event.kind === "liked"), false);

  const failing: SqlQuery = async (_sql, params) => {
    throw new Error(`db down ${params.join(" ")} Autobahn secret-db`);
  };
  const broken = createPostgresMusicLog(failing, KEY, { secrets: ["secret-db"] });
  await assert.rejects(() => recordSkip(broken, { title: "Autobahn", artist: "Kraftwerk" }, "request", WHEN), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, EN.memoryFailed);
    assert.equal(error.message.includes("db down"), false);
    assert.equal(`${error.message}\n${error.stack ?? ""}`.includes("Autobahn"), false);
    assert.equal(`${error.message}\n${error.stack ?? ""}`.includes("secret-db"), false);
    return true;
  });
});

test("a finished song is marked liked on the local table and a skipped song is not", async () => {
  const table = createTable();
  const env = {
    RADIO_DAYS_DATABASE_URL: LOCAL_URL,
    RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64"),
  };
  const opened = await openMusicLog(env, () => table.query, undefined, { now: () => WHEN, secrets: ["secret-db"] });
  assert.ok(opened);
  const started = await opened.append({ kind: "play", origin: "request", subject: { title: "Autobahn", artist: "Kraftwerk" }, at: WHEN });
  assert.equal(started.ok, true);
  const sealedBefore = table.rows[0]?.sealed;
  const finished = await notePlayedToEnd(opened, { title: "Autobahn", artist: "Kraftwerk" }, "request");
  assert.equal(finished.ok, true);
  if (finished.ok) {
    assert.equal(finished.event.liked, true);
    assert.equal(finished.event.kind, "play");
    assert.equal(finished.event.origin, "request");
    assert.equal(finished.event.id, started.ok ? started.event.id : "");
  }
  await opened.append({ kind: "play", origin: "tip", subject: { title: "Innervisions", artist: "Stevie Wonder" }, at: LATER });
  const tipped = await notePlayedToEnd(opened, { title: "Innervisions", artist: "Stevie Wonder" }, "tip");
  assert.equal(tipped.ok, true);
  await opened.append({ kind: "play", origin: "tip", subject: { title: "Blue", artist: "Joni Mitchell" }, at: LATER });
  await recordSkip(opened, { title: "Blue", artist: "Joni Mitchell" }, "tip", LATER);
  const skipped = await notePlayedToEnd(opened, { title: "Blue", artist: "Joni Mitchell" }, "tip");
  assert.equal(skipped.ok, false);
  const events = await opened.list();
  assert.equal(events.find((event) => event.subject.title === "Autobahn")?.liked, true);
  assert.equal(events.find((event) => event.subject.title === "Innervisions")?.liked, true);
  assert.equal(events.find((event) => event.subject.title === "Blue" && event.kind === "play")?.liked, false);
  assert.equal(events.find((event) => event.kind === "skip")?.liked, false);
  assert.equal(table.rows[0]?.sealed, sealedBefore);
  assert.equal(table.rows[0]?.liked, true);
  assert.equal(JSON.stringify(table.rows).includes("Autobahn"), false);
  assert.equal(JSON.stringify(table.rows).includes("Kraftwerk"), false);
  assert.equal(table.statements.some((sql) => sql === MUSIC_SQL.markLiked), true);
  assert.equal(table.statements.some((sql) => sql.startsWith("ALTER TABLE music_event")), true);

  table.rows.push({
    seq: 90,
    id: "evt_text",
    kind: "play",
    origin: "request",
    at: WHEN.toISOString(),
    sealed: sealedBefore ?? "",
    liked: "true",
  });
  const reread = await opened.list();
  assert.equal(reread.find((event) => event.id === "evt_text")?.liked, false);
});

test("a database error while marking a finished song keeps the title out of the error", async () => {
  const sealed = sealBytes(Buffer.from(JSON.stringify({ title: "Autobahn", artist: "Kraftwerk" }), "utf8"), KEY).toString("base64");
  const broken = createPostgresMusicLog(
    async (sql) => {
      if (sql === MUSIC_SQL.list) {
        return {
          rows: [{ seq: 1, id: "evt_one", kind: "play", origin: "tip", at: WHEN.toISOString(), sealed, liked: false }],
          rowCount: 1,
        };
      }
      throw new Error(`db down ${sql} Autobahn secret-db`);
    },
    KEY,
    { secrets: ["secret-db"] },
  );
  await assert.rejects(() => notePlayedToEnd(broken, { title: "Autobahn", artist: "Kraftwerk" }, "tip"), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, EN.memoryFailed);
    assert.equal(`${error.message}\n${error.stack ?? ""}`.includes("Autobahn"), false);
    assert.equal(`${error.message}\n${error.stack ?? ""}`.includes("secret-db"), false);
    assert.equal(`${error.message}\n${error.stack ?? ""}`.includes("db down"), false);
    return true;
  });
});

test("a failing music log does not stop the station", async () => {
  const lines: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    const heard = await replyTo("turn on P1", config, 0, searchEnv, async (url) => {
      if (url.includes("/search")) {
        return Response.json({ results: [{ title: "P1", content: "Live radio.", url: STREAM }] });
      }
      return new Response(Buffer.from([0xff, 0xfb, 0x90, 0x00]), {
        status: 200,
        headers: { "content-type": "audio/mpeg", "icy-name": "P1" },
      });
    }, {
      lookupHost: publicLookup,
      musicLog: {
        async append() {
          throw new Error("db down secret-db");
        },
        async list() {
          return [];
        },
        async notePlayedToEnd() {
          return { ok: false, error: EN.musicRefused };
        },
      },
    });
    assert.equal(heard.stationUrl, STREAM);
    assert.equal(heard.calledModel, false);
    assert.equal(heard.text, "Playing P1. The stream says P1.");
    assert.deepEqual(lines, [`${EN.memoryFailed}\n`]);
    assert.equal(lines.join("").includes("secret-db"), false);
    assert.equal(lines.join("").includes("db down"), false);
  } finally {
    process.stderr.write = write;
  }
});

test("the opened music log refuses a title that is an env secret", async () => {
  const table = createTable();
  const searchToken = "search-token-value";
  const pairingKey = "pairing-key-value";
  const modelKey = "model-api-key-value";
  const env = {
    RADIO_DAYS_DATABASE_URL: LOCAL_URL,
    RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64"),
    RADIO_DAYS_SEARCH_TOKEN: searchToken,
    RADIO_DAYS_PAIRING_KEY: pairingKey,
    RADIO_DAYS_API_KEY: modelKey,
    RADIO_DAYS_TTS_API_KEY: "tts-key-value",
    RADIO_DAYS_CALENDAR_TOKEN: "calendar-token-value",
    RADIO_DAYS_MAIL_TOKEN: "mail-token-value",
    RADIO_DAYS_MAIL_URL: "http://127.0.0.1:8098/mail",
  };
  const opened = await openMusicLog(env, () => table.query);
  assert.ok(opened);
  for (const title of [
    searchToken,
    pairingKey,
    modelKey,
    "tts-key-value",
    "calendar-token-value",
    "mail-token-value",
    "Night mail-token-value mix",
    "http://127.0.0.1:8098/mail",
  ]) {
    const saved = await opened.append({ kind: "play", origin: "request", subject: { title, artist: "Kraftwerk" }, at: WHEN });
    assert.equal(saved.ok, false);
    if (!saved.ok) {
      assert.equal(saved.error, EN.musicRefused);
      assert.equal(saved.error.includes(title), false);
    }
  }
  const kept = await opened.append({ kind: "play", origin: "request", subject: { title: "Autobahn", artist: "Kraftwerk" }, at: WHEN });
  assert.equal(kept.ok, true);
  const stored = JSON.stringify(table.rows);
  assert.equal(stored.includes(searchToken), false);
  assert.equal(stored.includes(pairingKey), false);
  assert.equal(stored.includes(modelKey), false);
  assert.equal(stored.includes("tts-key-value"), false);
  assert.equal(stored.includes("calendar-token-value"), false);
  assert.equal(stored.includes("mail-token-value"), false);
  assert.equal(stored.includes("8098"), false);
  assert.equal((await opened.list()).some((event) => event.subject.title === "Autobahn"), true);
});

test("a station the user asked for logs the request and the playback, without the utterance or the stream", async () => {
  const log = createMusicLog({ now: () => WHEN });
  const heard = await replyTo(`turn on P1 ${PHRASE}`, config, 3, searchEnv, stationFetch("P1", "Sveriges Radio"), {
    lookupHost: publicLookup,
    musicLog: log,
  });
  assert.equal(heard.stationUrl, STREAM);
  assert.equal(heard.calledModel, false);
  assert.equal(heard.usedTokens, 3);
  const events = await log.list();
  assert.deepEqual(events.map(view), [
    { kind: "request", origin: "request", at: WHEN.toISOString(), subject: { title: "P1", artist: "" } },
    { kind: "play", origin: "request", at: WHEN.toISOString(), subject: { title: "P1", artist: "" } },
  ]);
  const stored = JSON.stringify(events);
  assert.equal(stored.includes(PHRASE), false);
  assert.equal(stored.includes("turn on"), false);
  assert.equal(stored.includes("Sveriges Radio"), false);
  assert.equal(stored.includes(STREAM), false);
  assert.equal(stored.includes("search-token"), false);
  assert.equal(stored.includes("https://"), false);

  const hostile = createMusicLog({ now: () => WHEN, secrets: ["secret-db"] });
  const stillPlayed = await replyTo("turn on P1", config, 0, searchEnv, stationFetch("P1", "https://user:secret-db@evil.example/live"), {
    lookupHost: publicLookup,
    musicLog: hostile,
  });
  assert.equal(stillPlayed.stationUrl, STREAM);
  const kept = await hostile.list();
  assert.deepEqual(kept.map(view), [
    { kind: "request", origin: "request", at: WHEN.toISOString(), subject: { title: "P1", artist: "" } },
    { kind: "play", origin: "request", at: WHEN.toISOString(), subject: { title: "P1", artist: "" } },
  ]);
  assert.equal(JSON.stringify(kept).includes("secret-db"), false);
  assert.equal(JSON.stringify(kept).includes("evil.example"), false);

  const unnamed = createMusicLog({ secrets: ["secret-db-password"] });
  const unnamedPlay = await replyTo("turn on P1", config, 0, searchEnv, stationFetch("secret-db-password", ""), {
    lookupHost: publicLookup,
    musicLog: unnamed,
  });
  assert.equal(unnamedPlay.stationUrl, STREAM);
  assert.equal(unnamedPlay.text, "Playing P1.");
  const unnamedEvents = await unnamed.list();
  assert.deepEqual(
    unnamedEvents.map((event) => ({ kind: event.kind, title: event.subject.title })),
    [
      { kind: "request", title: "P1" },
      { kind: "play", title: "P1" },
    ],
  );
  assert.equal(JSON.stringify(unnamedEvents).includes("secret-db-password"), false);

  const missed = createMusicLog();
  const failed = await replyTo(`turn on P1 ${PHRASE}`, config, 0, searchEnv, async () => Response.json({ results: [] }), {
    lookupHost: publicLookup,
    musicLog: missed,
  });
  assert.equal(failed.stationUrl, undefined);
  assert.deepEqual(await missed.list(), []);
  assert.equal(JSON.stringify(await missed.list()).includes(PHRASE), false);
});

test("a station that starts is not marked liked", async () => {
  const log = createMusicLog({ now: () => WHEN });
  const heard = await replyTo("turn on P1", config, 0, searchEnv, stationFetch("P1", "Sveriges Radio"), {
    lookupHost: publicLookup,
    musicLog: log,
  });
  assert.equal(heard.stationUrl, STREAM);
  const events = await log.list();
  assert.deepEqual(
    events.map((event) => event.kind),
    ["request", "play"],
  );
  assert.equal(events.every((event) => event.liked === false), true);
});

test("the house completer writes a requested station into the same log", async () => {
  const log = createMusicLog({ now: () => WHEN });
  const dir = mkdtempSync(join(tmpdir(), "radio-days-music-"));
  const complete = houseCompleter(config, searchEnv, dir, stationFetch("P1", "Sveriges Radio"), publicLookup, log, null, scriptedHear);
  const heard = await complete(`play P1 ${PHRASE}`, 0);
  assert.equal(heard.stationUrl, STREAM);
  const events = await log.list();
  assert.deepEqual(
    events.map((event) => event.kind),
    ["request", "play"],
  );
  assert.equal(JSON.stringify(events).includes(PHRASE), false);
  assert.equal(events.every((event) => event.origin === "request"), true);
});

type Row = { seq: number; id: string; kind: string; origin: string; at: string; sealed: string; liked?: boolean | string };

function createTable(): { query: SqlQuery; statements: string[]; rows: Row[] } {
  const rows: Row[] = [];
  const statements: string[] = [];
  let seq = 0;
  const query: SqlQuery = async (sql, params) => {
    statements.push(sql);
    if (sql.startsWith("CREATE") || sql.startsWith("ALTER")) return { rows: [], rowCount: 0 };
    if (sql === MUSIC_SQL.markLiked) {
      const id = params[0];
      const row = rows.find((item) => item.id === id && item.kind === "play");
      if (row === undefined) return { rows: [], rowCount: 0 };
      row.liked = true;
      return { rows: [], rowCount: 1 };
    }
    if (sql === MUSIC_SQL.insert) {
      seq += 1;
      const id = params[0];
      const kind = params[1];
      const origin = params[2];
      const at = params[3];
      const sealed = params[4];
      if (typeof id !== "string" || typeof kind !== "string" || typeof origin !== "string" || typeof at !== "string" || typeof sealed !== "string") {
        throw new Error("bad insert");
      }
      rows.push({ seq, id, kind, origin, at, sealed, liked: false });
      return { rows: [], rowCount: 1 };
    }
    if (sql === MUSIC_SQL.list) return { rows: rows.map((row) => ({ ...row })), rowCount: rows.length };
    throw new Error("unexpected sql");
  };
  return { query, statements, rows };
}

function view(event: MusicEvent): Pick<MusicEvent, "kind" | "origin" | "at" | "subject"> {
  return { kind: event.kind, origin: event.origin, at: event.at, subject: event.subject };
}

function stationFetch(title: string, icyName: string): (url: string, init?: RequestInit) => Promise<Response> {
  return async (url, init) => {
    assert.equal(init?.redirect, "manual");
    if (url.includes("/search")) {
      assert.equal(url.includes("search-token"), false);
      return Response.json({ results: [{ title, content: PHRASE, url: STREAM }] });
    }
    return new Response(Buffer.from([0xff, 0xfb, 0x90, 0x00]), {
      status: 200,
      headers: { "content-type": "audio/mpeg", "icy-name": icyName },
    });
  };
}
