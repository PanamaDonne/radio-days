import assert from "node:assert/strict";
import test from "node:test";

import { sealBytes } from "../src/admin/crypto.ts";
import { ADMIN } from "../src/admin/errors.ts";
import { EN } from "../src/messages.ts";
import type { SqlQuery } from "../src/memory/store.ts";
import { createMusicLog, notePlayedToEnd, recordSkip, recordTip, type MusicEvent } from "../src/music/log.ts";
import { openTasteProfile } from "../src/music/open.ts";
import { TASTE_SQL, createPostgresTasteProfile, createTasteProfile, tasteSchemaStatements, type TasteStatement } from "../src/music/taste.ts";

const KEY = Buffer.alloc(32, 9);
const LOCAL_URL = "postgres://radio:secret-db@127.0.0.1:5432/radio_days";
const WHEN = new Date("2026-12-09T07:15:00.000Z");
const LATER = new Date("2026-12-09T07:16:00.000Z");
const AFTER = new Date("2026-12-09T07:17:00.000Z");

test("songs that played to the end become statements the user can read", async () => {
  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: "Autobahn", artist: "Kraftwerk" }, "request", WHEN);
  await finish(log, { title: "Radioactivity", artist: "Kraftwerk" }, "request", LATER);
  await finish(log, { title: "Blue", artist: "Joni Mitchell" }, "tip", LATER);
  await finish(log, { title: "bossa nova", artist: "" }, "request", AFTER);
  await log.append({ kind: "play", origin: "request", subject: { title: "Innervisions", artist: "Stevie Wonder" }, at: WHEN });
  await recordSkip(log, { title: "Innervisions", artist: "Stevie Wonder" }, "request", LATER);
  await log.append({ kind: "request", origin: "request", subject: { title: "P1", artist: "" }, at: WHEN });
  await recordTip(log, { title: "Remain in Light", artist: "Talking Heads" }, WHEN);
  await log.append({ kind: "play", origin: "tip", subject: { title: "Remain in Light", artist: "Talking Heads" }, at: WHEN });

  const profile = createTasteProfile();
  const statements = await profile.sync(await log.list());
  assert.deepEqual(
    statements.map(view),
    [
      { text: "You like Kraftwerk", source: "log", dimension: "artist" },
      { text: "You like Joni Mitchell", source: "log", dimension: "artist" },
      { text: "You like bossa nova", source: "log", dimension: "artist" },
    ],
  );
  assert.equal(new Set(statements.map((statement) => statement.id)).size, 3);
  for (const statement of statements) assert.match(statement.id, /^taste_[0-9a-f-]{36}$/);
  const stored = JSON.stringify(statements);
  assert.equal(stored.includes("Autobahn"), false);
  assert.equal(stored.includes("Radioactivity"), false);
  assert.equal(stored.includes("Innervisions"), false);
  assert.equal(stored.includes("like:"), false);
  assert.equal("basis" in (statements[0] ?? {}), false);

  const copied = statements[0];
  assert.ok(copied);
  copied.text = "changed";
  assert.equal((await profile.list())[0]?.text, "You like Kraftwerk");
});

test("the first spelling is kept and a later play of the same artist does not add a second statement", async () => {
  const profile = createTasteProfile();
  const first = await profile.sync([liked("kraftwerk", LATER), liked("Kraftwerk", WHEN), liked("Åsa", AFTER), liked("åsa", AFTER)]);
  assert.deepEqual(first.map(view), [
    { text: "You like Kraftwerk", source: "log", dimension: "artist" },
    { text: "You like Åsa", source: "log", dimension: "artist" },
  ]);
  const again = await profile.sync([liked("Kraftwerk", WHEN), liked("kraftwerk", LATER), liked("Åsa", AFTER)]);
  assert.equal(again.length, 2);
  assert.equal(again[0]?.id, first[0]?.id);
  assert.equal(again[1]?.id, first[1]?.id);

  const lower = createTasteProfile();
  const rough = await lower.sync([liked("kraftwerk", WHEN)]);
  assert.equal(rough[0]?.text, "You like kraftwerk");
  assert.equal(rough[0]?.source, "log");
  assert.equal(rough[0]?.dimension, "artist");
  const spelled = await lower.sync([liked("kraftwerk", LATER), liked("Kraftwerk", WHEN)]);
  assert.equal(spelled[0]?.text, "You like Kraftwerk");
  assert.equal(spelled[0]?.source, "log");
  assert.equal(spelled[0]?.dimension, "artist");
  assert.equal(spelled[0]?.id, rough[0]?.id);
});

test("a statement can be edited, and the user's wording wins when the profile is built again", async () => {
  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: "Autobahn", artist: "Kraftwerk" }, "request", WHEN);
  await finish(log, { title: "Blue", artist: "Joni Mitchell" }, "tip", LATER);
  const profile = createTasteProfile();
  const built = await profile.sync(await log.list());
  const kraftwerk = built.find((statement) => statement.text === "You like Kraftwerk");
  assert.ok(kraftwerk);

  const edited = await profile.edit({ id: kraftwerk.id, text: "  You like bossa nova  " });
  assert.equal(edited.ok, true);
  if (!edited.ok) return;
  assert.deepEqual(view(edited.statement), { text: "You like bossa nova", source: "user", dimension: "artist" });
  assert.equal(edited.statement.id, kraftwerk.id);

  await finish(log, { title: "Radioactivity", artist: "Kraftwerk" }, "request", AFTER);
  const rebuilt = await profile.sync(await log.list());
  assert.deepEqual(rebuilt.map(view), [
    { text: "You like bossa nova", source: "user", dimension: "artist" },
    { text: "You like Joni Mitchell", source: "log", dimension: "artist" },
  ]);

  const genre = await profile.edit({ id: kraftwerk.id, text: "You like bossa nova", dimension: "genre" });
  assert.equal(genre.ok, true);
  if (!genre.ok) return;
  assert.equal(genre.statement.dimension, "genre");
  assert.equal(genre.statement.source, "user");
  const kept = await profile.sync(await log.list());
  assert.equal(kept.find((statement) => statement.id === kraftwerk.id)?.dimension, "genre");
  assert.equal(kept.find((statement) => statement.id === kraftwerk.id)?.text, "You like bossa nova");
  assert.equal(kept.some((statement) => statement.text === "You like Kraftwerk"), false);

  await profile.sync([]);
  assert.deepEqual((await profile.list()).map(view), [{ text: "You like bossa nova", source: "user", dimension: "genre" }]);
});

test("a statement can cover similar artists, a record label, an era, or a genre", async () => {
  const profile = createTasteProfile();
  const samples = [
    ["similar_artists", "You like artists similar to Kraftwerk"],
    ["era", "You like music from the same time as Kraftwerk"],
    ["genre", "You like bossa nova"],
  ] as const;
  for (const [dimension, text] of samples) {
    const added = await profile.add({ text, dimension });
    assert.equal(added.ok, true);
    if (!added.ok) return;
    assert.deepEqual(view(added.statement), { text, source: "user", dimension });
    assert.equal(added.statement.label, null);
  }
  const sameLabel = await profile.add({
    text: "You like artists on the same record label as Kraftwerk",
    dimension: "record_label",
    label: "Kling Klang",
  });
  assert.equal(sameLabel.ok, true);
  if (!sameLabel.ok) return;
  assert.deepEqual(view(sameLabel.statement), {
    text: "You like artists on the same record label as Kraftwerk",
    source: "user",
    dimension: "record_label",
  });
  assert.equal(sameLabel.statement.label, "Kling Klang");
  const unknown = await profile.add({ text: "You like jazz", dimension: "mood" });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.error, EN.tasteRefused);
  const missing = await profile.add({ text: "You like jazz" });
  assert.equal(missing.ok, false);

  const log = createMusicLog({ now: () => WHEN });
  await finish(log, { title: "Autobahn", artist: "Kraftwerk" }, "request", WHEN);
  const rebuilt = await profile.sync(await log.list());
  assert.deepEqual(rebuilt.map(view), [
    { text: "You like artists similar to Kraftwerk", source: "user", dimension: "similar_artists" },
    { text: "You like music from the same time as Kraftwerk", source: "user", dimension: "era" },
    { text: "You like bossa nova", source: "user", dimension: "genre" },
    { text: "You like artists on the same record label as Kraftwerk", source: "user", dimension: "record_label" },
    { text: "You like Kraftwerk", source: "log", dimension: "artist" },
  ]);

  const era = rebuilt.find((statement) => statement.dimension === "era");
  assert.ok(era);
  const rejected = await profile.edit({ id: era.id, text: "You like jazz", dimension: "mood" });
  assert.equal(rejected.ok, false);
  const withoutLabel = await profile.edit({ id: era.id, text: "You like artists on Warp", dimension: "record_label" });
  assert.equal(withoutLabel.ok, false);
  const moved = await profile.edit({ id: era.id, text: "You like artists on Warp", dimension: "record_label", label: "Warp" });
  assert.equal(moved.ok, true);
  if (!moved.ok) return;
  assert.equal(moved.statement.dimension, "record_label");
  assert.equal(moved.statement.label, "Warp");
  assert.equal(moved.statement.source, "user");
  const again = await profile.sync(await log.list());
  const keptLabel = again.find((statement) => statement.id === era.id);
  assert.equal(keptLabel?.text, "You like artists on Warp");
  assert.equal(keptLabel?.dimension, "record_label");
  assert.equal(keptLabel?.label, "Warp");
  assert.equal(keptLabel?.source, "user");
  assert.equal(again.filter((statement) => statement.dimension === "record_label").length, 2);
});

test("a record-label claim is kept only for a small indie label", async () => {
  const profile = createTasteProfile({ secrets: ["secret-db"] });
  const sentence = "You like artists on the same record label as Kraftwerk";
  const unnamed = await profile.add({ text: sentence, dimension: "record_label" });
  assert.equal(unnamed.ok, false);
  for (const label of ["Warner", "Sony Music", "Universal", "EMI", "Def Jam", "Columbia Records", "Warner.", "Sony/BMG", "Sony, Inc"]) {
    const major = await profile.add({ text: sentence, dimension: "record_label", label });
    assert.equal(major.ok, false, label);
    if (!major.ok) assert.equal(major.error, EN.tasteRefused);
  }
  const namedMajor = await profile.add({ text: "You like artists on Warner", dimension: "record_label", label: "Kling Klang" });
  assert.equal(namedMajor.ok, false);
  const extra = await profile.add({ text: "You like bossa nova", dimension: "genre", label: "Warp" });
  assert.equal(extra.ok, false);
  const secret = await profile.add({ text: sentence, dimension: "record_label", label: "secret-db" });
  assert.equal(secret.ok, false);
  if (!secret.ok) assert.equal(secret.error.includes("secret-db"), false);

  const indie = await profile.add({ text: sentence, dimension: "record_label", label: "  Kling Klang  " });
  assert.equal(indie.ok, true);
  if (!indie.ok) return;
  assert.equal(indie.statement.label, "Kling Klang");
  const renamed = await profile.edit({ id: indie.statement.id, text: sentence, label: "4AD" });
  assert.equal(renamed.ok, true);
  if (!renamed.ok) return;
  assert.equal(renamed.statement.label, "4AD");
  const majorEdit = await profile.edit({ id: indie.statement.id, text: sentence, label: "BMG" });
  assert.equal(majorEdit.ok, false);
  assert.equal((await profile.list())[0]?.label, "4AD");
  assert.equal(JSON.stringify(await profile.list()).includes("Warner"), false);
  assert.equal(JSON.stringify(await profile.list()).includes("secret-db"), false);
});

test("the user can add a statement, and a removed statement is not learned again from the log", async () => {
  const events = [liked("Kraftwerk", WHEN), liked("Björk", LATER)];
  const profile = createTasteProfile();
  const built = await profile.sync(events);
  const added = await profile.add({ text: "You like bossa nova", dimension: "genre" });
  assert.equal(added.ok, true);
  if (!added.ok) return;
  assert.deepEqual(view(added.statement), { text: "You like bossa nova", source: "user", dimension: "genre" });

  const duplicate = await profile.add({ text: "you like BOSSA NOVA", dimension: "genre" });
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.equal(duplicate.error, EN.tasteRefused);
  const kraftwerk = built.find((statement) => statement.text === "You like Kraftwerk");
  assert.ok(kraftwerk);
  const clash = await profile.edit({ id: kraftwerk.id, text: "You like Björk" });
  assert.equal(clash.ok, false);

  const removed = await profile.remove({ id: kraftwerk.id });
  assert.equal(removed.ok, true);
  assert.equal((await profile.list()).some((statement) => statement.id === kraftwerk.id), false);
  const rebuilt = await profile.sync(events);
  assert.equal(rebuilt.some((statement) => statement.text === "You like Kraftwerk"), false);
  assert.equal(rebuilt.some((statement) => statement.text === "You like Björk"), true);
  assert.equal(rebuilt.some((statement) => statement.id === added.statement.id), true);

  const restored = await profile.add({ text: "You like Kraftwerk", dimension: "artist" });
  assert.equal(restored.ok, true);
  if (!restored.ok) return;
  assert.equal(restored.statement.source, "user");
  assert.equal(restored.statement.id, kraftwerk.id);
  const kept = await profile.sync(events);
  assert.equal(kept.find((statement) => statement.id === kraftwerk.id)?.text, "You like Kraftwerk");
  assert.equal(kept.find((statement) => statement.id === kraftwerk.id)?.source, "user");
});

test("a secret, a stream address, an extra field, or a long statement is refused", async () => {
  const profile = createTasteProfile({ secrets: ["secret-db", "mail-token-value"] });
  const refused = [
    { text: "You like secret-db", dimension: "artist" },
    { text: "Night mail-token-value mix", dimension: "genre" },
    { text: "You like https://user:secret-db@evil.example/live", dimension: "record_label", label: "Kling Klang" },
    { text: "Bearer secret-db-token", dimension: "artist" },
    { text: "data:audio/wav;base64,AAAA", dimension: "genre" },
    { text: "password=secret-db", dimension: "artist" },
    { text: "line one\nYou like jazz", dimension: "genre" },
    { text: "   ", dimension: "era" },
    { text: "å".repeat(161), dimension: "genre" },
    { text: "You like jazz", dimension: "mood" },
    { text: "You like jazz" },
    { text: "You like jazz", dimension: "genre", note: "extra" },
    { note: "missing" },
  ];
  for (const input of refused) {
    const saved = await profile.add(input);
    assert.equal(saved.ok, false);
    if (!saved.ok) {
      assert.equal(saved.error, EN.tasteRefused);
      assert.equal(saved.error.includes("secret-db"), false);
      assert.equal(saved.error.includes("mail-token-value"), false);
    }
  }
  const kept = await profile.add({ text: ` ${"å".repeat(160)} `, dimension: "genre" });
  assert.equal(kept.ok, true);
  if (kept.ok) assert.equal(kept.statement.text, "å".repeat(160));
  const missing = await profile.edit({ id: "taste_missing", text: "You like jazz" });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.error.includes("taste_missing"), false);
  const gone = await profile.remove({ id: "nope", text: "secret-db" });
  assert.equal(gone.ok, false);
  assert.equal(JSON.stringify(await profile.list()).includes("secret-db"), false);
  assert.equal(JSON.stringify(await profile.list()).includes("https://"), false);

  const leaked = createTasteProfile({ secrets: ["secret-db"] });
  await leaked.sync([liked("secret-db", WHEN), liked("https://evil.example/live", WHEN, { subject: { title: "P1", artist: "https://evil.example/live" } })]);
  assert.deepEqual(await leaked.list(), []);
  await leaked.sync([{ not: "an event" } as unknown as MusicEvent]);
  const pinned = await leaked.add({ text: "You like Björk", dimension: "artist" });
  assert.equal(pinned.ok, true);
  await leaked.sync([{ not: "an event" } as unknown as MusicEvent]);
  await leaked.sync("nope" as unknown as MusicEvent[]);
  assert.deepEqual((await leaked.list()).map(view), [{ text: "You like Björk", source: "user", dimension: "artist" }]);
});

test("the profile keeps at most 100 statements and the user's own statements stay", async () => {
  const profile = createTasteProfile();
  const events: MusicEvent[] = [];
  for (let index = 0; index < 101; index += 1) events.push(liked(`Artist ${index}`, new Date(Date.UTC(2026, 11, 9, 7, 0, index))));
  const listed = await profile.sync(events);
  assert.equal(listed.length, 100);
  assert.equal(listed[0]?.text, "You like Artist 0");
  assert.equal(listed[99]?.text, "You like Artist 99");
  assert.equal(listed.some((statement) => statement.text === "You like Artist 100"), false);
  const overflow = await profile.add({ text: "You like bossa nova", dimension: "genre" });
  assert.equal(overflow.ok, false);

  const owned = createTasteProfile();
  for (let index = 0; index < 100; index += 1) {
    const added = await owned.add({ text: `You like own ${index}`, dimension: "artist" });
    assert.equal(added.ok, true);
  }
  const synced = await owned.sync([liked("Kraftwerk", WHEN)]);
  assert.equal(synced.length, 100);
  assert.equal(synced.some((statement) => statement.text === "You like Kraftwerk"), false);
  assert.equal(synced.every((statement) => statement.source === "user"), true);
});

test("the taste profile stays on the local database and a remote database is not contacted", async () => {
  let connections = 0;
  const connect = (): SqlQuery => {
    connections += 1;
    return async () => ({ rows: [], rowCount: 0 });
  };
  const env = {
    RADIO_DAYS_DATABASE_URL: LOCAL_URL,
    RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64"),
  };
  assert.equal(await openTasteProfile({ RADIO_DAYS_ADMIN_DATA_KEY: env.RADIO_DAYS_ADMIN_DATA_KEY }, connect), null);
  assert.equal(connections, 0);
  await assert.rejects(
    () => openTasteProfile({ ...env, RADIO_DAYS_DATABASE_URL: "postgres://radio:secret-db@8.8.8.8:5432/radio_days" }, connect),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, EN.memoryRemote);
      assert.equal(error.message.includes("secret-db"), false);
      return true;
    },
  );
  await assert.rejects(
    () => openTasteProfile({ ...env, RADIO_DAYS_DATABASE_URL: "postgres://radio:secret-db@db.example.com/radio_days" }, connect),
    (error: unknown) => error instanceof Error && error.message === EN.memoryRemote,
  );
  await assert.rejects(
    () =>
      openTasteProfile({ ...env, RADIO_DAYS_DATABASE_URL: "postgres://radio:secret-db@radio-days.local/radio_days" }, connect, async () => [
        "8.8.8.8",
      ]),
    (error: unknown) => error instanceof Error && error.message === EN.memoryRemote,
  );
  await assert.rejects(() => openTasteProfile({ RADIO_DAYS_DATABASE_URL: LOCAL_URL }, connect), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, ADMIN.dataKey);
    return true;
  });
  assert.equal(connections, 0);

  const schema = tasteSchemaStatements().join("\n");
  assert.match(schema, /taste_statement/);
  assert.match(schema, /source text NOT NULL CHECK \(source IN \('log', 'user'\)\)/);
  assert.match(schema, /dimension text NOT NULL CHECK \(dimension IN \('artist', 'similar_artists', 'record_label', 'era', 'genre'\)\)/);
  assert.match(schema, /dismissed boolean NOT NULL DEFAULT false/);
  assert.match(schema, /sealed text NOT NULL/);
  assert.equal(schema.includes("Kraftwerk"), false);
  assert.equal(schema.includes("bossa"), false);
  assert.equal(schema.includes(" text text"), false);
});

test("a saved statement is sealed on the local table and the user's edit survives a restart", async () => {
  const table = createTable();
  const env = {
    RADIO_DAYS_DATABASE_URL: LOCAL_URL,
    RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64"),
    RADIO_DAYS_SEARCH_TOKEN: "search-token-value",
  };
  const opened = await openTasteProfile(env, () => table.query);
  assert.ok(opened);
  const built = await opened.sync([liked("Kraftwerk", WHEN, { subject: { title: "Autobahn", artist: "Kraftwerk" } }), liked("Björk", LATER)]);
  assert.deepEqual(built.map(view), [
    { text: "You like Kraftwerk", source: "log", dimension: "artist" },
    { text: "You like Björk", source: "log", dimension: "artist" },
  ]);
  const leaked = await opened.add({ text: "You like search-token-value", dimension: "artist" });
  assert.equal(leaked.ok, false);
  if (!leaked.ok) {
    assert.equal(leaked.error, EN.tasteRefused);
    assert.equal(leaked.error.includes("search-token-value"), false);
  }
  const kraftwerk = built[0];
  assert.ok(kraftwerk);
  const edited = await opened.edit({ id: kraftwerk.id, text: "You like bossa nova", dimension: "genre" });
  assert.equal(edited.ok, true);
  const indie = await opened.add({
    text: "You like artists on the same record label as Kraftwerk",
    dimension: "record_label",
    label: "Kling Klang",
  });
  assert.equal(indie.ok, true);
  assert.equal(table.statements.some((sql) => sql === TASTE_SQL.insert), true);
  assert.equal(table.statements.some((sql) => sql === TASTE_SQL.update), true);
  assert.equal(tasteSchemaStatements().every((statement) => table.statements.includes(statement)), true);
  assertSealed(table.rows);

  const restarted = createPostgresTasteProfile(table.query, KEY, { secrets: ["search-token-value"] });
  const rebuilt = await restarted.sync([
    liked("Kraftwerk", WHEN, { subject: { title: "Autobahn", artist: "Kraftwerk" } }),
    liked("Björk", LATER),
    liked("Stevie Wonder", AFTER),
  ]);
  assert.deepEqual(rebuilt.map(view), [
    { text: "You like bossa nova", source: "user", dimension: "genre" },
    { text: "You like Björk", source: "log", dimension: "artist" },
    { text: "You like artists on the same record label as Kraftwerk", source: "user", dimension: "record_label" },
    { text: "You like Stevie Wonder", source: "log", dimension: "artist" },
  ]);
  assert.equal(rebuilt.find((statement) => statement.dimension === "record_label")?.label, "Kling Klang");
  assert.equal(rebuilt[0]?.id, kraftwerk.id);
  const removed = await restarted.remove({ id: rebuilt[1]?.id });
  assert.equal(removed.ok, true);
  const blockedAgain = await restarted.considerProposal({
    text: "You like the band Björk",
    dimension: "artist",
    label: null,
    basis: "like:björk",
  });
  assert.equal(blockedAgain.decision, "skip");
  if (blockedAgain.decision === "skip") assert.equal(blockedAgain.reason, "blocked");
  const afterRemoval = createPostgresTasteProfile(table.query, KEY);
  const kept = await afterRemoval.sync([liked("Björk", LATER), liked("Kraftwerk", WHEN)]);
  assert.equal(kept.some((statement) => statement.text === "You like Björk"), false);
  assert.equal(kept.some((statement) => statement.text === "You like bossa nova"), true);
  assert.equal(table.rows.some((row) => row.dismissed === true), true);
  assertSealed(table.rows);
  assert.equal(JSON.stringify(table.rows).includes("search-token-value"), false);
  assert.equal(table.statements.join("\n").includes("Kraftwerk"), false);
  assert.equal(table.statements.join("\n").includes("bossa"), false);
});

test("a database error keeps the statement and the secret out of the error", async () => {
  const failing: SqlQuery = async (_sql, params) => {
    throw new Error(`db down ${params.join(" ")} You like bossa nova secret-db`);
  };
  const broken = createPostgresTasteProfile(failing, KEY, { secrets: ["secret-db"] });
  await assert.rejects(() => broken.add({ text: "You like bossa nova", dimension: "genre" }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, EN.memoryFailed);
    const detail = `${error.message}\n${error.stack ?? ""}`;
    assert.equal(detail.includes("bossa"), false);
    assert.equal(detail.includes("secret-db"), false);
    assert.equal(detail.includes("db down"), false);
    return true;
  });
});

test("a sealed row with a secret, an extra field, or a bad id is not shown", async () => {
  const table = createTable();
  const profile = createPostgresTasteProfile(table.query, KEY, { secrets: ["secret-db"] });
  const secret = seal({ text: "You like secret-db", source: "log", dimension: "artist", basis: "like:secret-db", dismissed: false });
  const audio = seal({ text: "You like Björk", source: "user", dimension: "artist", basis: null, dismissed: false, audio: "pcm-bytes" });
  const trusted = seal({ text: "You like Björk", source: "user", dimension: "genre", basis: null, dismissed: false });
  const major = seal({
    text: "You like artists on the same record label as Kraftwerk",
    source: "user",
    dimension: "record_label",
    label: "Warner",
    basis: null,
    dismissed: false,
  });
  const indie = seal({ text: "You like artists on Warp", source: "user", dimension: "record_label", label: "Warp", basis: null, dismissed: false });
  table.rows.push(
    { seq: "4", id: "taste_00000000-0000-4000-8000-000000000004", source: "log", dimension: "artist", dismissed: true, sealed: trusted },
    { seq: 5, id: "taste_00000000-0000-4000-8000-000000000005", source: "log", dimension: "artist", dismissed: false, sealed: secret },
    { seq: 6, id: "taste_00000000-0000-4000-8000-000000000006", source: "user", dimension: "artist", dismissed: false, sealed: audio },
    { seq: 7, id: "evt_plain", source: "user", dimension: "artist", dismissed: false, sealed: trusted },
    { seq: 8, id: "taste_00000000-0000-4000-8000-000000000008", source: "user", dimension: "record_label", dismissed: false, sealed: major },
    { seq: 9, id: "taste_00000000-0000-4000-8000-000000000009", source: "user", dimension: "record_label", dismissed: false, sealed: indie },
  );
  const listed = await profile.list();
  assert.deepEqual(listed.map(view), [
    { text: "You like Björk", source: "user", dimension: "genre" },
    { text: "You like artists on Warp", source: "user", dimension: "record_label" },
  ]);
  assert.equal(listed[1]?.label, "Warp");
  const stored = JSON.stringify(listed);
  assert.equal(stored.includes("Warner"), false);
  assert.equal(stored.includes("secret-db"), false);
  assert.equal(stored.includes("pcm-bytes"), false);
  assert.equal(stored.includes("evt_plain"), false);
  assert.equal(listed[0]?.id, "taste_00000000-0000-4000-8000-000000000004");
});

function view(statement: TasteStatement): Pick<TasteStatement, "text" | "source" | "dimension"> {
  return { text: statement.text, source: statement.source, dimension: statement.dimension };
}

async function finish(
  log: ReturnType<typeof createMusicLog>,
  subject: { title: string; artist: string },
  origin: "request" | "tip",
  at: Date,
): Promise<void> {
  const started = await log.append({ kind: "play", origin: origin, subject: subject, at: at });
  assert.equal(started.ok, true);
  const ended = await notePlayedToEnd(log, subject, origin);
  assert.equal(ended.ok, true);
}

function liked(artist: string, at: Date, extras: Partial<MusicEvent> = {}): MusicEvent {
  return {
    id: `evt_${artist}-${at.toISOString()}`,
    at: at.toISOString(),
    kind: "play",
    origin: "request",
    subject: { title: "Låt", artist },
    liked: true,
    ...extras,
  };
}

function seal(payload: Record<string, unknown>): string {
  return sealBytes(Buffer.from(JSON.stringify(payload), "utf8"), KEY).toString("base64");
}

const DIMENSIONS = ["artist", "similar_artists", "record_label", "era", "genre"];

type Row = {
  seq: number | string;
  id: string;
  source: string;
  dimension: string;
  dismissed: boolean | string;
  sealed: string;
};

function createTable(): { query: SqlQuery; statements: string[]; rows: Row[] } {
  const rows: Row[] = [];
  const statements: string[] = [];
  let seq = 0;
  const query: SqlQuery = async (sql, params) => {
    statements.push(sql);
    if (sql.startsWith("CREATE")) return { rows: [], rowCount: 0 };
    if (sql === TASTE_SQL.delete) {
      const index = rows.findIndex((row) => row.id === params[0]);
      if (index < 0) return { rows: [], rowCount: 0 };
      rows.splice(index, 1);
      return { rows: [], rowCount: 1 };
    }
    if (sql === TASTE_SQL.update) {
      const row = rows.find((item) => item.id === params[0]);
      if (row === undefined) return { rows: [], rowCount: 0 };
      const source = params[1];
      const dimension = params[2];
      const dismissed = params[3];
      const sealed = params[4];
      if ((source !== "log" && source !== "user") || !isDimension(dimension) || typeof dismissed !== "boolean" || typeof sealed !== "string") {
        throw new Error("bad update");
      }
      row.source = source;
      row.dimension = dimension;
      row.dismissed = dismissed;
      row.sealed = sealed;
      return { rows: [], rowCount: 1 };
    }
    if (sql === TASTE_SQL.insert) {
      seq += 1;
      const id = params[0];
      const source = params[1];
      const dimension = params[2];
      const dismissed = params[3];
      const sealed = params[4];
      if (typeof id !== "string" || (source !== "log" && source !== "user") || !isDimension(dimension) || typeof dismissed !== "boolean" || typeof sealed !== "string") {
        throw new Error("bad insert");
      }
      rows.push({ seq, id, source, dimension, dismissed, sealed });
      return { rows: [], rowCount: 1 };
    }
    if (sql === TASTE_SQL.list) return { rows: rows.map((row) => ({ ...row })), rowCount: rows.length };
    throw new Error("unexpected sql");
  };
  return { query, statements, rows };
}

function isDimension(value: unknown): value is string {
  return typeof value === "string" && DIMENSIONS.includes(value);
}

function assertSealed(rows: readonly Row[]): void {
  const stored = JSON.stringify(rows);
  for (const word of ["Kraftwerk", "Autobahn", "Björk", "bossa", "You like", "Stevie", "Kling Klang"]) {
    assert.equal(stored.includes(word), false, word);
  }
  for (const row of rows) {
    const bytes = Buffer.from(row.sealed, "base64");
    assert.equal(bytes.includes(Buffer.from("Kraftwerk")), false);
    assert.equal(bytes.includes(Buffer.from("You like")), false);
    assert.equal(bytes.includes(Buffer.from("bossa")), false);
    assert.equal(bytes.includes(Buffer.from("Björk")), false);
    assert.equal(bytes.includes(Buffer.from("Kling Klang")), false);
  }
}
