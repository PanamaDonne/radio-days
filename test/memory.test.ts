import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { ADMIN } from "../src/admin/errors.ts";
import { EN } from "../src/messages.ts";
import { clearStoredNotes } from "../src/memory/open.ts";
import { postgresQuery } from "../src/memory/pg.ts";
import { databaseUrlIsLocal, memorySchemaStatements, type QueryResult, type SqlQuery } from "../src/memory/store.ts";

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

test("clearing notes does not connect when the database is remote or resolves outside the house", async () => {
  let connections = 0;
  const connect = (): SqlQuery => {
    connections += 1;
    return async () => ({ rows: [], rowCount: 0 });
  };
  const env = {
    RADIO_DAYS_DATABASE_URL: "postgres://radio:secret-db@db.example.com/radio_days",
    RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64"),
  };
  await assert.rejects(() => clearStoredNotes(env, connect), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, EN.memoryRemote);
    assert.equal(error.message.includes("secret-db"), false);
    assert.equal(error.message.includes(FACT), false);
    return true;
  });
  assert.equal(connections, 0);

  await assert.rejects(
    () =>
      clearStoredNotes(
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
    () => clearStoredNotes({ RADIO_DAYS_DATABASE_URL: LOCAL_URL }, connect),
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
  assert.match(schema, /DELETE FROM household_memory/);
  assert.equal(schema.includes(FACT), false);
});

test("clearing notes deletes every leftover row and does not keep the text", async () => {
  const statements: string[] = [];
  const rows = ["sealed-note"];
  const query: SqlQuery = async (sql) => {
    statements.push(sql);
    if (sql === "DELETE FROM household_memory") rows.length = 0;
    return empty();
  };
  await clearStoredNotes(
    {
      RADIO_DAYS_DATABASE_URL: LOCAL_URL,
      RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64"),
    },
    () => query,
  );
  for (const statement of memorySchemaStatements()) {
    assert.equal(statements.includes(statement), true, statement);
  }
  assert.equal(rows.length, 0);
  assert.equal(JSON.stringify(statements).includes("sealed-note"), false);
  assert.equal(JSON.stringify(statements).includes(FACT), false);
});

test("a database error while clearing notes stays a fixed line", async () => {
  const query: SqlQuery = async () => {
    throw new Error(`secret-db ${FACT}`);
  };
  await assert.rejects(
    () =>
      clearStoredNotes(
        {
          RADIO_DAYS_DATABASE_URL: LOCAL_URL,
          RADIO_DAYS_ADMIN_DATA_KEY: KEY.toString("base64"),
        },
        () => query,
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, EN.memoryFailed);
      assert.equal(error.message.includes("secret-db"), false);
      assert.equal(error.message.includes(FACT), false);
      return true;
    },
  );
});

function empty(): QueryResult {
  return { rows: [], rowCount: 0 };
}
