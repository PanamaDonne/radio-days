import { lookup } from "node:dns/promises";

import { dataKeyFromEnv } from "../admin/crypto.ts";
import { ADMIN } from "../admin/errors.ts";
import { hostNeedsResolution, resolvedAddressesAreLocal } from "../local-url.ts";
import { EN } from "../messages.ts";
import { postgresQuery } from "./pg.ts";
import { createPostgresMemoryStore, databaseUrlIsLocal, ensureMemorySchema, type MemoryStore, type SqlQuery } from "./store.ts";
import { createMemorySession, type MemoryLogLine, type MemorySession } from "./voice.ts";

async function defaultLookup(hostname: string): Promise<readonly string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

export async function openMemoryStore(
  env: NodeJS.ProcessEnv,
  connect: (connectionString: string) => SqlQuery = postgresQuery,
  lookupHost: (hostname: string) => Promise<readonly string[]> = defaultLookup,
): Promise<MemoryStore | null> {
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
  const query = connect(raw.trim());
  await ensureMemorySchema(query);
  return createPostgresMemoryStore(query, key);
}

export function memoryLoader(
  env: NodeJS.ProcessEnv,
  connect?: (connectionString: string) => SqlQuery,
  lookupHost?: (hostname: string) => Promise<readonly string[]>,
): () => Promise<MemoryStore | null> {
  let pending: Promise<MemoryStore | null> | null = null;
  return () => {
    if (pending === null) {
      pending = openMemoryStore(env, connect, lookupHost).catch((error: unknown) => {
        pending = null;
        throw error;
      });
    }
    return pending;
  };
}

export async function openServerMemory(
  env: NodeJS.ProcessEnv,
  connect?: (connectionString: string) => SqlQuery,
  log?: (line: MemoryLogLine) => void,
  lookupHost?: (hostname: string) => Promise<readonly string[]>,
): Promise<MemorySession | null> {
  const store = await openMemoryStore(env, connect, lookupHost);
  if (store === null) return null;
  return createMemorySession(store, log);
}
