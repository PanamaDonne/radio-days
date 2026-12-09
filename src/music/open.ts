import { openLocalDatabase } from "../memory/open.ts";
import type { SqlQuery } from "../memory/store.ts";
import { secretValues } from "../worker-env.ts";
import { createPostgresMusicLog, ensureMusicLogSchema, type MusicLog, type MusicLogOptions } from "./log.ts";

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
