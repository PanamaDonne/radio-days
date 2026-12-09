import { lookup } from "node:dns/promises";

import { dataKeyFromEnv } from "../admin/crypto.ts";
import { ADMIN } from "../admin/errors.ts";
import { hostNeedsResolution, resolvedAddressesAreLocal } from "../local-url.ts";
import { EN } from "../messages.ts";
import { databaseSecrets, postgresQuery } from "./pg.ts";
import { databaseUrlIsLocal, ensureMemorySchema, type SqlQuery } from "./store.ts";

async function defaultLookup(hostname: string): Promise<readonly string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

export type LocalDatabase = {
  query: SqlQuery;
  key: Buffer;
  secrets: readonly string[];
};

export async function openLocalDatabase(
  env: NodeJS.ProcessEnv,
  connect: (connectionString: string) => SqlQuery = postgresQuery,
  lookupHost: (hostname: string) => Promise<readonly string[]> = defaultLookup,
): Promise<LocalDatabase | null> {
  const raw = env.RADIO_DAYS_DATABASE_URL;
  if (raw === undefined || raw.trim().length === 0) return null;
  if (!databaseUrlIsLocal(raw)) throw new Error(EN.memoryRemote);
  const url = new URL(raw.trim());
  if (hostNeedsResolution(url.hostname)) {
    let addresses: readonly string[];
    try {
      addresses = await lookupHost(url.hostname);
    } catch {
      throw new Error(EN.memoryRemote);
    }
    if (!resolvedAddressesAreLocal(addresses)) throw new Error(EN.memoryRemote);
  }
  const key = dataKeyFromEnv(env);
  if (key === null) throw new Error(ADMIN.dataKey);
  return { query: connect(raw.trim()), key, secrets: databaseSecrets(raw) };
}

export async function clearStoredNotes(
  env: NodeJS.ProcessEnv,
  connect: (connectionString: string) => SqlQuery = postgresQuery,
  lookupHost: (hostname: string) => Promise<readonly string[]> = defaultLookup,
): Promise<void> {
  const opened = await openLocalDatabase(env, connect, lookupHost);
  if (opened === null) return;
  await ensureMemorySchema(opened.query);
}

export function noteClearer(
  env: NodeJS.ProcessEnv,
  connect?: (connectionString: string) => SqlQuery,
  lookupHost?: (hostname: string) => Promise<readonly string[]>,
): () => Promise<void> {
  let pending: Promise<void> | null = null;
  return () => {
    if (pending === null) {
      pending = clearStoredNotes(env, connect, lookupHost).catch((error: unknown) => {
        pending = null;
        throw error;
      });
    }
    return pending;
  };
}
