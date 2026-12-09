import { Pool } from "pg";

import { EN } from "../messages.ts";
import { scrubError } from "../secrets.ts";
import { databaseUrlIsLocal, type SqlQuery } from "./store.ts";

type MemoryPool = {
  query(sql: string, values: readonly unknown[]): Promise<{ rows: readonly unknown[]; rowCount: number | null }>;
  on(event: "error", listener: () => void): void;
};

export function postgresQuery(
  connectionString: string,
  openPool: (connectionString: string) => MemoryPool = openLocalPool,
  log: (line: string) => void = writeMemoryFailure,
): SqlQuery {
  if (!databaseUrlIsLocal(connectionString)) throw new Error(EN.memoryRemote);
  const pool = openPool(connectionString);
  pool.on("error", () => {
    log(EN.memoryFailed);
  });
  const secrets = databaseSecrets(connectionString);
  return async (sql, params) => {
    try {
      const result = await pool.query(sql, params);
      return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
    } catch (error) {
      throw scrubError(error, secrets, EN.memoryFailed);
    }
  };
}

function openLocalPool(connectionString: string): MemoryPool {
  return new Pool({ connectionString, max: 4 });
}

function writeMemoryFailure(line: string): void {
  process.stderr.write(`${line}\n`);
}

export function databaseSecrets(connectionString: string): string[] {
  const secrets = [connectionString.trim(), connectionString];
  try {
    const url = new URL(connectionString.trim());
    if (url.password.length > 0) {
      secrets.push(url.password);
      secrets.push(decodeURIComponent(url.password));
    }
  } catch {
    return secrets;
  }
  return secrets;
}
