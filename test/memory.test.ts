import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createAdminRuntime, handleAdmin, type AdminRuntime } from "../src/admin/handle.ts";
import { loadAdminState } from "../src/admin/store.ts";
import { ADMIN } from "../src/admin/errors.ts";
import { resolveConfig } from "../src/config.ts";
import { EN } from "../src/messages.ts";
import { openMemoryStore, openServerMemory } from "../src/memory/open.ts";
import { postgresQuery } from "../src/memory/pg.ts";
import {
  MEMORY_SQL,
  createPostgresMemoryStore,
  databaseUrlIsLocal,
  memorySchemaStatements,
  type QueryResult,
  type SqlQuery,
} from "../src/memory/store.ts";
import { MEMORY_LOG, answerWithMemory, createMemorySession, type MemoryLogLine } from "../src/memory/voice.ts";
import { serverComplete } from "../src/reply.ts";

const FACT = "my name is fact-marker-north";
const KEY = Buffer.alloc(32, 9);
const LOCAL_URL = "postgres://radio:secret-db@127.0.0.1:5432/radio_days";

test("a memory database on a public host, a cloud host, or a redirected host is refused", () => {
  assert.equal(databaseUrlIsLocal(LOCAL_URL), true);
  assert.equal(databaseUrlIsLocal("postgresql://radio@192.168.1.20:5432/radio_days"), true);
  assert.equal(databaseUrlIsLocal("postgres://[::1]/radio_days"), true);
  assert.equal(databaseUrlIsLocal("postgres:///radio_days"), true);
  for (const url of [
    "postgres://radio:secret-db@8.8.8.8:5432/radio_days",
    "postgres://radio:secret-db@1.1.1.1/radio_days",
    "postgres://radio:secret-db@db.example.com/radio_days",
    "postgres://radio:secret-db@169.254.169.254/radio_days",
    "postgres://[fe80::1]/radio_days",
    "https://127.0.0.1/radio_days",
    "postgres://127.0.0.1/radio_days?host=8.8.8.8",
    "postgres://127.0.0.1/radio_days?hostaddr=1.1.1.1",
    "",
  ]) {
    assert.equal(databaseUrlIsLocal(url), false, url);
  }

  assert.throws(
    () => postgresQuery("postgres://radio:secret-db@8.8.8.8:5432/radio_days"),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, EN.memoryRemote);
      assert.equal(error.message.includes("secret-db"), false);
      return true;
    },
  );
});

test("a dropped database connection logs a fixed line and leaves the process up", () => {
  const pool = Object.assign(new EventEmitter(), {
    query: () => Promise.reject(new Error(EN.memoryFailed)),
  });
  const lines: string[] = [];
  postgresQuery(
    LOCAL_URL,
    () => pool,
    (line) => {
      lines.push(line);
    },
  );
  const failure = new Error("terminating connection due to administrator command secret-db");
  assert.doesNotThrow(() => {
    pool.emit("error", failure);
  });
  assert.deepEqual(lines, [EN.memoryFailed]);
  assert.equal(JSON.stringify(lines).includes("secret-db"), false);
  assert.equal(JSON.stringify(lines).includes("administrator"), false);
});

test("opening memory does not connect when the database is remote or resolves outside the house", async () => {
  let connections = 0;
  const connect = (): SqlQuery => {
    connections += 1;
    return async () => ({ rows: [], rowCount: 0 });
  };
  const env = {
    RADIO_DAYS_DATABASE_URL: "postgres://radio:secret-db@db.example.com/radio_days",
    RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64"),
  };
  await assert.rejects(() => openMemoryStore(env, connect), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, EN.memoryRemote);
    assert.equal(error.message.includes("secret-db"), false);
    assert.equal(error.message.includes(FACT), false);
    return true;
  });
  assert.equal(connections, 0);

  await assert.rejects(
    () =>
      openMemoryStore(
        { ...env, RADIO_DAYS_DATABASE_URL: "postgres://radio:secret-db@radio-days.local:5432/radio_days" },
        connect,
        async () => ["8.8.8.8"],
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, EN.memoryRemote);
      return true;
    },
  );
  assert.equal(connections, 0);

  await assert.rejects(
    () => openServerMemory({ RADIO_DAYS_DATABASE_URL: LOCAL_URL }, connect),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, ADMIN.dataKey);
      return true;
    },
  );
  assert.equal(connections, 0);
});

test("the memory schema is pgvector and holds no personal text", () => {
  const schema = memorySchemaStatements().join("\n");
  assert.match(schema, /vector\(/);
  assert.match(schema, /household_memory/);
  assert.equal(schema.includes(FACT), false);
  assert.match(MEMORY_SQL.recall, /<=>/);
  assert.match(MEMORY_SQL.recall, /::vector/);
});

test("a stored note is kept off the model prompt, and a habit is not a memory kind", async () => {
  const table = createTable();
  const lines: MemoryLogLine[] = [];
  const env = {
    RADIO_DAYS_DATABASE_URL: LOCAL_URL,
    RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64"),
  };
  const opened = await openServerMemory(env, () => table.query);
  assert.ok(opened);
  const session = createMemorySession(table.store(), (line) => lines.push(line));

  const remembered = await answerWithMemory({
    command: "remember that my name is fact-marker-north",
    usedTokens: 4,
    session,
    reply: unexpectedModel,
  });
  assert.equal(remembered.text, EN.memorySaved);
  assert.equal(remembered.calledModel, false);
  assert.equal(remembered.usedTokens, 4);

  const later = createMemorySession(table.store(), (line) => lines.push(line));
  let seen: readonly string[] = ["sent"];
  const recalled = await answerWithMemory({
    command: "what is my name",
    usedTokens: 0,
    session: later,
    reply: async (_command, facts) => {
      seen = facts;
      return { text: "You asked me to remember a name.", calledModel: true, usedTokens: 9 };
    },
  });
  assert.equal(recalled.calledModel, true);
  assert.deepEqual(seen, []);
  assert.equal(recalled.text.includes(FACT), false);
  assert.equal(recalled.text.includes("secret-db"), false);
  const matched = await table.store().recall("what is my name");
  assert.equal(matched.some((item) => item.text === FACT), true);

  const listed = await answerWithMemory({ command: "what do you remember", usedTokens: 0, session: later, reply: unexpectedModel });
  assert.equal(listed.calledModel, false);
  assert.equal(listed.text.includes(FACT), true);
  assert.equal(listed.text.includes("tea at eight"), false);

  for (const line of lines) {
    assert.equal(Object.values(MEMORY_LOG).includes(line), true, line);
    assert.equal(line.includes(FACT), false, line);
    assert.equal(line.includes("secret-db"), false, line);
  }
  const stored = JSON.stringify(table.rows);
  assert.equal(stored.includes(FACT), false);
  for (const row of table.rows) {
    assert.equal(Buffer.from(row.sealed, "base64").includes(Buffer.from(FACT)), false);
  }
  assert.equal(table.statements.some((sql) => sql === MEMORY_SQL.recall), true);
  assert.equal(table.statements.join("\n").includes(FACT), false);
  assert.equal(memorySchemaStatements().every((statement) => table.statements.includes(statement)), true);
});

test("voice and admin edit and delete the same memory, and deletion is not recalled", async () => {
  const table = createTable();
  const lines: MemoryLogLine[] = [];
  const session = createMemorySession(table.store(), (line) => lines.push(line));
  await answerWithMemory({ command: `remember that ${FACT}`, usedTokens: 0, session, reply: unexpectedModel });
  const edited = await answerWithMemory({
    command: "change the memory fact-marker-north to my name is fact-marker-south",
    usedTokens: 0,
    session,
    reply: unexpectedModel,
  });
  assert.equal(edited.text, EN.memoryUpdated);
  assert.equal((await table.store().list()).some((item) => item.text === FACT), false);
  assert.equal((await table.store().list()).some((item) => item.text === "my name is fact-marker-south"), true);

  const dir = mkdtempSync(join(tmpdir(), "radio-days-memory-"));
  const runtime = adminRuntime(dir, table.store());
  const signed = await signIn(runtime);
  assert.equal(signed.memories?.[0]?.text, "my name is fact-marker-south");
  const memoryId = signed.memories?.[0]?.id ?? "";
  const renamed = await post(runtime, signed, { action: "save-memory", id: memoryId, text: "my name is fact-marker-west" });
  assert.equal(renamed.status, 200);
  assert.equal(view(renamed.body).memories?.[0]?.text, "my name is fact-marker-west");
  const removed = await post(runtime, signed, { action: "delete-memory", id: memoryId });
  assert.deepEqual(view(removed.body).memories, []);

  const refused = await post(runtime, signed, { action: "save-habit", text: "tea at nine", consent: true });
  assert.equal(refused.status, 400);
  assert.equal(view(refused.body).error, ADMIN.refused);
  assert.equal(JSON.stringify(refused.body).includes("tea at nine"), false);

  const wifi = await post(runtime, signed, { action: "save-wifi", ssid: "Home", password: "wifi-secret" });
  assert.equal(wifi.status, 200);
  const raw = readFileSync(join(dir, "admin-state.bin"));
  assert.equal(raw.includes(Buffer.from(FACT)), false);
  assert.equal(raw.includes(Buffer.from("fact-marker-west")), false);
  assert.equal(raw.includes(Buffer.from("tea at nine")), false);
  assert.equal(raw.includes(Buffer.from("wifi-secret")), false);
  const file = loadAdminState(dir, KEY);
  assert.deepEqual(file.memories, []);
  assert.equal(existsSync(join(dir, "admin-state.bin")), true);

  let seen: readonly string[] = ["missing"];
  await answerWithMemory({
    command: "what is my name",
    usedTokens: 0,
    session: createMemorySession(table.store(), (line) => lines.push(line)),
    reply: async (_command, facts) => {
      seen = facts;
      return { text: "I have no name stored.", calledModel: true, usedTokens: 3 };
    },
  });
  assert.deepEqual(seen, []);
  for (const line of lines) assert.equal(line.includes("fact-marker"), false);
});

test("a database error does not keep the memory text", async () => {
  const failing: SqlQuery = async (_sql, params) => {
    throw new Error(`db down ${params.join(" ")} ${FACT}`);
  };
  const store = createPostgresMemoryStore(failing, KEY);
  await assert.rejects(() => store.save({ id: null, kind: "memory", text: FACT, consent: true }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, EN.memoryFailed);
    assert.equal(`${error.message}\n${error.stack ?? ""}`.includes(FACT), false);
    return true;
  });
});

test("opening the memory store deletes a leftover habit row", async () => {
  const table = createTable();
  await table.query(MEMORY_SQL.insert, ["habit-1", "habit", "sealed-habit", "[0]"]);
  assert.equal(table.rows.some((row) => row.kind === "habit"), true);
  const opened = await openServerMemory(
    { RADIO_DAYS_DATABASE_URL: LOCAL_URL, RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64") },
    () => table.query,
  );
  assert.ok(opened);
  assert.equal(table.rows.some((row) => row.kind === "habit"), false);
  assert.equal((await opened.store.list()).length, 0);
});

test("the house server forgets a spoken note and does not send it to the model", async () => {
  const table = createTable();
  const memory = await openServerMemory(
    { RADIO_DAYS_DATABASE_URL: LOCAL_URL, RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64") },
    () => table.query,
  );
  assert.ok(memory);
  const config = resolveConfig("default");
  const env = {
    RADIO_DAYS_PROVIDER_BASE_URL: "http://127.0.0.1:11434/v1",
    RADIO_DAYS_MODEL: "local-model",
    RADIO_DAYS_API_KEY: "fake-key",
  };
  const bodies: string[] = [];
  const complete = serverComplete(config, env, memory, async (_url, init) => {
    bodies.push(String(init?.body));
    return Response.json({ choices: [{ message: { content: "North." } }], usage: { total_tokens: 8 } });
  });
  await memory.store.save({ id: null, kind: "memory", text: FACT, consent: true });
  const answered = await complete("what is my name", 0);
  assert.equal(answered.calledModel, true);
  assert.equal(bodies.some((body) => body.includes(FACT)), false);
  assert.equal(bodies.some((body) => body.includes("fake-key")), false);
  assert.equal(answered.text.includes(FACT), false);

  bodies.length = 0;
  const forgotten = await complete(`forget ${FACT}`, 0);
  assert.equal(forgotten.calledModel, false);
  assert.equal(forgotten.text, EN.memoryForgotten);
  assert.equal(bodies.length, 0);
  assert.equal((await memory.store.list()).some((item) => item.text === FACT), false);
  const listed = await complete("what do you remember", 0);
  assert.equal(listed.calledModel, false);
  assert.equal(listed.text, EN.memoryEmpty);
});

type Row = { id: string; kind: string; sealed: string; embedding: string; createdAt: number };

function createTable(): { query: SqlQuery; statements: string[]; rows: Row[]; store: () => ReturnType<typeof createPostgresMemoryStore> } {
  const rows: Row[] = [];
  const statements: string[] = [];
  let clock = 0;
  const query: SqlQuery = async (sql, params) => {
    statements.push(sql);
    if (sql.startsWith("CREATE")) return empty();
    if (sql === "DELETE FROM household_memory WHERE kind <> 'memory'") {
      const before = rows.length;
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index];
        if (row !== undefined && row.kind !== "memory") rows.splice(index, 1);
      }
      return { rows: [], rowCount: before - rows.length };
    }
    if (sql === MEMORY_SQL.insert) {
      rows.push({
        id: String(params[0]),
        kind: String(params[1]),
        sealed: String(params[2]),
        embedding: String(params[3]),
        createdAt: ++clock,
      });
      return empty();
    }
    if (sql === MEMORY_SQL.update) {
      const found = rows.find((row) => row.id === params[0]);
      if (found === undefined) return empty();
      found.sealed = String(params[1]);
      found.embedding = String(params[2]);
      return { rows: [], rowCount: 1 };
    }
    if (sql === MEMORY_SQL.delete) {
      const index = rows.findIndex((row) => row.id === params[0]);
      if (index < 0) return empty();
      rows.splice(index, 1);
      return { rows: [], rowCount: 1 };
    }
    if (sql === MEMORY_SQL.byId) {
      const found = rows.find((row) => row.id === params[0]);
      if (found === undefined) return empty();
      return { rows: [{ id: found.id, kind: found.kind, sealed: found.sealed }], rowCount: 1 };
    }
    if (sql === MEMORY_SQL.list) return listed([...rows].sort((left, right) => left.createdAt - right.createdAt));
    if (sql === MEMORY_SQL.recall) return listed(rows.slice(0, typeof params[1] === "number" ? params[1] : rows.length));
    throw new Error("unexpected sql");
  };
  return {
    query,
    statements,
    rows,
    store: () => createPostgresMemoryStore(query, KEY),
  };
}

function empty(): QueryResult {
  return { rows: [], rowCount: 0 };
}

function listed(rows: readonly Row[]): QueryResult {
  return {
    rows: rows.map((row) => ({ id: row.id, kind: row.kind, sealed: row.sealed })),
    rowCount: rows.length,
  };
}

function adminRuntime(dir: string, memory: ReturnType<typeof createPostgresMemoryStore>): AdminRuntime {
  return createAdminRuntime({
    env: {
      RADIO_DAYS_ADMIN_ALLOWLIST: "allowed@example.com",
      RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64"),
    },
    dataDir: dir,
    adminPort: 4317,
    now: () => 1_000,
    whois: async () => ({ UserProfile: { LoginName: "allowed@example.com" } }),
    serveStatus: async () => ({
      Web: { "radio.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4317" } } } },
    }),
    memory,
  });
}

async function signIn(runtime: AdminRuntime): Promise<View> {
  const opened = await handleAdmin({ method: "GET", peerAddress: "127.0.0.1", headers: { host: "127.0.0.1" }, rawBody: "" }, runtime);
  const csrf = view(opened.body).csrf ?? "";
  const csrfCookie = opened.cookies.find((cookie) => cookie.startsWith("radio_days_csrf="))?.split(";")[0] ?? "";
  const signed = await handleAdmin(
    {
      method: "POST",
      peerAddress: "127.0.0.1",
      headers: { host: "127.0.0.1", cookie: csrfCookie, "x-csrf-token": csrf, "tailscale-user-login": "allowed@example.com" },
      rawBody: JSON.stringify({ action: "sign-in" }),
    },
    runtime,
  );
  return { ...view(signed.body), sessionCookie: signed.cookies.find((cookie) => cookie.startsWith("radio_days_session=")) ?? "" };
}

async function post(runtime: AdminRuntime, signed: View, body: unknown) {
  return handleAdmin(
    {
      method: "POST",
      peerAddress: "127.0.0.1",
      headers: {
        host: "127.0.0.1",
        cookie: signed.sessionCookie?.split(";")[0] ?? "",
        "x-csrf-token": signed.csrf ?? "",
      },
      rawBody: JSON.stringify(body),
    },
    runtime,
  );
}

type View = {
  csrf?: string;
  error?: string;
  sessionCookie?: string;
  memories?: { id: string; text: string }[];
  habits?: { id: string; text: string }[];
};

function view(body: unknown): View {
  if (typeof body !== "object" || body === null) return {};
  return body as View;
}

async function unexpectedModel(): Promise<{ text: string; calledModel: boolean; usedTokens: number }> {
  throw new Error("the model was called");
}
