import { openLocalDatabase } from "../memory/open.ts";
import type { SqlQuery } from "../memory/store.ts";
import { secretValues } from "../worker-env.ts";
import { createPostgresMusicLog, ensureMusicLogSchema, type MusicLog, type MusicLogOptions } from "./log.ts";
import { createPostgresTasteProposalStore, ensureTasteProposalSchema, type TasteProposalOptions, type TasteProposalStore } from "./nightly.ts";
import { createPostgresTasteProfile, ensureTasteSchema, type TasteProfile, type TasteProfileOptions } from "./taste.ts";

export async function openMusicLog(
  env: NodeJS.ProcessEnv,
  connect?: (connectionString: string) => SqlQuery,
  lookupHost?: (hostname: string) => Promise<readonly string[]>,
  options: MusicLogOptions = {},
): Promise<MusicLog | null> {
  const opened = await openLocalDatabase(env, connect, lookupHost);
  if (opened === null) return null;
  const secrets = [...opened.secrets, ...secretValues(env), ...(options.secrets ?? [])];
  await ensureMusicLogSchema(opened.query, secrets);
  return createPostgresMusicLog(opened.query, opened.key, { now: options.now, secrets });
}

export async function openTasteProfile(
  env: NodeJS.ProcessEnv,
  connect?: (connectionString: string) => SqlQuery,
  lookupHost?: (hostname: string) => Promise<readonly string[]>,
  options: TasteProfileOptions = {},
): Promise<TasteProfile | null> {
  const opened = await openLocalDatabase(env, connect, lookupHost);
  if (opened === null) return null;
  const secrets = [...opened.secrets, ...secretValues(env), ...(options.secrets ?? [])];
  await ensureTasteSchema(opened.query, secrets);
  return createPostgresTasteProfile(opened.query, opened.key, { secrets });
}

export async function openTasteProposals(
  env: NodeJS.ProcessEnv,
  connect?: (connectionString: string) => SqlQuery,
  lookupHost?: (hostname: string) => Promise<readonly string[]>,
  options: TasteProposalOptions = {},
): Promise<TasteProposalStore | null> {
  const opened = await openLocalDatabase(env, connect, lookupHost);
  if (opened === null) return null;
  const secrets = [...opened.secrets, ...secretValues(env), ...(options.secrets ?? [])];
  await ensureTasteProposalSchema(opened.query, secrets);
  return createPostgresTasteProposalStore(opened.query, opened.key, { secrets });
}
