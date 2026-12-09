import { isLocalModelBaseUrl } from "../local-url.ts";
import { EN } from "../messages.ts";
import { scrubError } from "../secrets.ts";

export type QueryResult = {
  rows: readonly unknown[];
  rowCount: number;
};

export type SqlQuery = (sql: string, params: readonly unknown[]) => Promise<QueryResult>;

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

export function memorySchemaStatements(): readonly string[] {
  return [
    "CREATE EXTENSION IF NOT EXISTS vector",
    `CREATE TABLE IF NOT EXISTS household_memory (
  id text PRIMARY KEY,
  kind text NOT NULL,
  sealed text NOT NULL,
  embedding vector(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
)`,
    "DELETE FROM household_memory",
  ];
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
