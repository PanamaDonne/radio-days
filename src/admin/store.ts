import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";

import { safeWritePath } from "../safe-path.ts";
import { dataKeyFromEnv, openBytes, sealBytes } from "./crypto.ts";
import { ADMIN } from "./errors.ts";
import { emptyState, stateFromJson, type AdminState } from "./state.ts";

const FILE_NAME = "admin-state.bin";
const TMP_NAME = "admin-state.bin.tmp";

export function loadAdminState(dir: string, key: Buffer | null): AdminState {
  const path = safeWritePath(dir, FILE_NAME);
  if (!existsSync(path)) return emptyState();
  if (key === null) throw new Error(ADMIN.dataKey);
  return stateFromJson(JSON.parse(openBytes(readFileSync(path), key).toString("utf8")) as unknown);
}

export function saveAdminState(dir: string, key: Buffer | null, state: AdminState): void {
  if (key === null) throw new Error(ADMIN.dataKey);
  assertDir(dir);
  mkdirSync(dir, { recursive: true });
  const path = safeWritePath(dir, FILE_NAME);
  const tmp = safeWritePath(dir, TMP_NAME);
  const blob = sealBytes(Buffer.from(JSON.stringify(state), "utf8"), key);
  writeFileSync(tmp, blob, { mode: 0o600 });
  renameSync(tmp, path);
}

export function housePairingForServer(dir: string, env: NodeJS.ProcessEnv): () => string | null {
  return () => pairingHashForHouse(dir, dataKeyFromEnv(env));
}

export function pairingHashForHouse(dir: string, key: Buffer | null): string | null {
  try {
    const path = safeWritePath(dir, FILE_NAME);
    if (!existsSync(path) || key === null) return null;
    return stateFromJson(JSON.parse(openBytes(readFileSync(path), key).toString("utf8")) as unknown).pairingKeyHash;
  } catch {
    return null;
  }
}

function assertDir(dir: string): void {
  try {
    if (lstatSync(dir).isSymbolicLink()) throw new Error("Refusing to follow a symlink");
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
