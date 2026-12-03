import { Pool } from "pg";

import { EN } from "../messages.ts";
import { scrubError } from "../secrets.ts";
import { databaseUrlIsLocal, type SqlQuery } from "./store.ts";

export function postgresQuery(connectionString: string): SqlQuery {
  if (!databaseUrlIsLocal(connectionString)) throw new Error(EN.memoryRemote);
  const pool = new Pool({ connectionString, max: 4 });
  const secrets = secretParts(connectionString);
  return async (sql, params) => {
    try {
      const result = await pool.query(sql, [...params]);
      return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
    } catch (error) {
      throw scrubError(error, secrets, EN.memoryFailed);
    }
  };
}

function secretParts(connectionString: string): string[] {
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
