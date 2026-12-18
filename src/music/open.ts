import { openLocalDatabase } from "../memory/open.ts";
import type { SqlQuery } from "../memory/store.ts";
import { secretValues } from "../worker-env.ts";
import { createPostgresMusicLog, ensureMusicLogSchema, type MusicLog, type MusicLogOptions } from "./log.ts";
import { createPostgresTasteProposalStore, ensureTasteProposalSchema, type TasteProposalOptions, type TasteProposalStore } from "./nightly.ts";
import { createPostgresTasteProfile, ensureTasteSchema, type TasteProfile, type TasteProfileOptions } from "./taste.ts";

async function openHouseStore<T, Options extends { secrets?: readonly string[] }>(
  env: NodeJS.ProcessEnv,
  connect: ((connectionString: string) => SqlQuery) | undefined,
  lookupHost: ((hostname: string) => Promise<readonly string[]>) | undefined,
  options: Options,
  ensure: (query: SqlQuery, secrets: readonly string[]) => Promise<void>,
  create: (query: SqlQuery, key: Buffer, options: Options & { secrets: string[] }) => T,
): Promise<T | null> {
  const opened = await openLocalDatabase(env, connect, lookupHost);
  if (opened === null) return null;
  const secrets = [...opened.secrets, ...secretValues(env), ...(options.secrets ?? [])];
  await ensure(opened.query, secrets);
  return create(opened.query, opened.key, { ...options, secrets });
}

export async function openMusicLog(
  env: NodeJS.ProcessEnv,
  connect?: (connectionString: string) => SqlQuery,
  lookupHost?: (hostname: string) => Promise<readonly string[]>,
  options: MusicLogOptions = {},
): Promise<MusicLog | null> {
  return openHouseStore(env, connect, lookupHost, options, ensureMusicLogSchema, createPostgresMusicLog);
}

export async function openTasteProfile(
  env: NodeJS.ProcessEnv,
  connect?: (connectionString: string) => SqlQuery,
  lookupHost?: (hostname: string) => Promise<readonly string[]>,
  options: TasteProfileOptions = {},
): Promise<TasteProfile | null> {
  return openHouseStore(env, connect, lookupHost, options, ensureTasteSchema, createPostgresTasteProfile);
}

export async function openTasteProposals(
  env: NodeJS.ProcessEnv,
  connect?: (connectionString: string) => SqlQuery,
  lookupHost?: (hostname: string) => Promise<readonly string[]>,
  options: TasteProposalOptions = {},
): Promise<TasteProposalStore | null> {
  return openHouseStore(env, connect, lookupHost, options, ensureTasteProposalSchema, createPostgresTasteProposalStore);
}
