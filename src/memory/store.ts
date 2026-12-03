import { randomUUID } from "node:crypto";

import { openBytes, sealBytes } from "../admin/crypto.ts";
import { ADMIN } from "../admin/errors.ts";
import { isLocalModelBaseUrl } from "../local-url.ts";
import { EN } from "../messages.ts";
import { scrubError } from "../secrets.ts";
import { EMBEDDING_DIM, RECALL_MIN, cosineSimilarity, embedText, vectorLiteral, type Embedder } from "./embed.ts";

export type MemoryKind = "memory" | "habit";

export type MemoryItem = {
  id: string;
  kind: MemoryKind;
  text: string;
};

export type QueryResult = {
  rows: readonly unknown[];
  rowCount: number;
};

export type SqlQuery = (sql: string, params: readonly unknown[]) => Promise<QueryResult>;

export type MemoryStore = {
  list(): Promise<MemoryItem[]>;
  save(input: { id: string | null; kind: MemoryKind; text: string; consent: boolean }): Promise<
    { ok: true; item: MemoryItem } | { ok: false; error: string }
  >;
  delete(id: string): Promise<boolean>;
  recall(text: string, limit?: number): Promise<MemoryItem[]>;
};

const MAX_TEXT = 2_000;
const MAX_ITEMS = 100;
const RECALL_CANDIDATES = 20;

export function memorySchemaStatements(): readonly string[] {
  return [
    "CREATE EXTENSION IF NOT EXISTS vector",
    `CREATE TABLE IF NOT EXISTS household_memory (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('memory', 'habit')),
  sealed text NOT NULL,
  embedding vector(${EMBEDDING_DIM}) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
)`,
  ];
}

export const MEMORY_SQL = {
  insert: "INSERT INTO household_memory (id, kind, sealed, embedding) VALUES ($1, $2, $3, $4::vector)",
  update: "UPDATE household_memory SET sealed = $2, embedding = $3::vector WHERE id = $1",
  delete: "DELETE FROM household_memory WHERE id = $1",
  byId: "SELECT id, kind, sealed FROM household_memory WHERE id = $1",
  list: "SELECT id, kind, sealed FROM household_memory ORDER BY created_at, id",
  recall: "SELECT id, kind, sealed FROM household_memory ORDER BY embedding <=> $1::vector LIMIT $2",
} as const;

const DATABASE_OVERRIDES = new Set(["host", "hostname", "hostaddr", "options", "port"]);

export function databaseUrlIsLocal(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return false;
  for (const key of url.searchParams.keys()) {
    if (DATABASE_OVERRIDES.has(key.toLowerCase())) return false;
  }
  if (url.hostname.length === 0) return true;
  const bare = url.hostname.replace(/^\[|\]$/g, "");
  const host = bare.includes(":") ? `[${bare}]` : bare;
  return isLocalModelBaseUrl(`http://${host}/`);
}

export async function ensureMemorySchema(query: SqlQuery): Promise<void> {
  for (const statement of memorySchemaStatements()) {
    try {
      await query(statement, []);
    } catch (error) {
      throw scrubError(error, [], EN.memoryFailed);
    }
  }
}

export function createPostgresMemoryStore(query: SqlQuery, key: Buffer, embed: Embedder = embedText): MemoryStore {
  const run = async (sql: string, params: readonly unknown[], secrets: readonly string[]): Promise<QueryResult> => {
    try {
      return await query(sql, params);
    } catch (error) {
      throw scrubError(error, [...secrets, ...stringParams(params)], EN.memoryFailed);
    }
  };

  const openRow = (row: unknown): MemoryItem | null => {
    const parsed = readRow(row);
    if (parsed === null) return null;
    const text = unseal(parsed.sealed, key);
    if (text === null) return null;
    return { id: parsed.id, kind: parsed.kind, text };
  };

  return {
    async list() {
      const result = await run(MEMORY_SQL.list, [], []);
      const items: MemoryItem[] = [];
      for (const row of result.rows) {
        const item = openRow(row);
        if (item !== null) items.push(item);
      }
      return items;
    },
    async save(input) {
      if (input.kind === "habit" && input.consent !== true) return { ok: false, error: ADMIN.habit };
      const text = cleanText(input.text);
      if (text === null) return { ok: false, error: ADMIN.refused };
      const sealed = sealBytes(Buffer.from(text, "utf8"), key).toString("base64");
      const embedding = vectorLiteral(embed(text));
      if (input.id !== null) {
        const existing = await run(MEMORY_SQL.byId, [input.id], [text, input.id]);
        const row = existing.rows[0];
        const parsed = row === undefined ? null : readRow(row);
        if (parsed === null || parsed.kind !== input.kind) return { ok: false, error: ADMIN.refused };
        await run(MEMORY_SQL.update, [input.id, sealed, embedding], [text, input.id]);
        return { ok: true, item: { id: input.id, kind: input.kind, text } };
      }
      const listed = await run(MEMORY_SQL.list, [], [text]);
      const sameKind = listed.rows.filter((row) => readRow(row)?.kind === input.kind).length;
      if (sameKind >= MAX_ITEMS) return { ok: false, error: ADMIN.refused };
      const id = `mem_${randomUUID()}`;
      await run(MEMORY_SQL.insert, [id, input.kind, sealed, embedding], [text, id]);
      return { ok: true, item: { id, kind: input.kind, text } };
    },
    async delete(id) {
      const result = await run(MEMORY_SQL.delete, [id], [id]);
      return result.rowCount > 0;
    },
    async recall(text, limit = 5) {
      const cleaned = text.trim();
      if (cleaned.length === 0) return [];
      const result = await run(MEMORY_SQL.recall, [vectorLiteral(embed(cleaned)), RECALL_CANDIDATES], [cleaned]);
      const queryVector = embed(cleaned);
      return result.rows
        .map((row) => openRow(row))
        .filter((item): item is MemoryItem => item !== null)
        .map((item) => ({ item, score: cosineSimilarity(queryVector, embed(item.text)) }))
        .filter((entry) => entry.score >= RECALL_MIN)
        .sort((left, right) => right.score - left.score)
        .slice(0, limit)
        .map((entry) => entry.item);
    },
  };
}

export async function applyStoredMemory(
  store: MemoryStore,
  body: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const action = body.action;
  if (action === "save-memory") return saveKind(store, body, "memory");
  if (action === "save-habit") return saveKind(store, body, "habit");
  if (action === "delete-memory" || action === "delete-habit") {
    if (typeof body.id !== "string" || body.id.length === 0) return { ok: false, error: ADMIN.refused };
    const kind = action === "delete-memory" ? "memory" : "habit";
    const found = (await store.list()).find((item) => item.id === body.id && item.kind === kind);
    if (found === undefined) return { ok: false, error: ADMIN.refused };
    await store.delete(found.id);
    return { ok: true };
  }
  return { ok: false, error: ADMIN.refused };
}

async function saveKind(
  store: MemoryStore,
  body: Record<string, unknown>,
  kind: MemoryKind,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (kind === "habit" && body.consent !== true) return { ok: false, error: ADMIN.habit };
  if (typeof body.text !== "string") return { ok: false, error: ADMIN.refused };
  const saved = await store.save({
    id: typeof body.id === "string" ? body.id : null,
    kind,
    text: body.text,
    consent: kind === "habit",
  });
  if (!saved.ok) return saved;
  return { ok: true };
}

function cleanText(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_TEXT) return null;
  return trimmed;
}

function unseal(sealed: string, key: Buffer): string | null {
  try {
    return openBytes(Buffer.from(sealed, "base64"), key).toString("utf8");
  } catch {
    return null;
  }
}

function readRow(row: unknown): { id: string; kind: MemoryKind; sealed: string } | null {
  if (typeof row !== "object" || row === null) return null;
  if (!("id" in row) || !("kind" in row) || !("sealed" in row)) return null;
  const { id, kind, sealed } = row;
  if (typeof id !== "string" || typeof sealed !== "string") return null;
  if (kind !== "memory" && kind !== "habit") return null;
  return { id, kind, sealed };
}

function stringParams(params: readonly unknown[]): string[] {
  const values: string[] = [];
  for (const param of params) {
    if (typeof param === "string" && param.length > 0) values.push(param);
  }
  return values;
}
