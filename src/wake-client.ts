import type { ChildProcess } from "node:child_process";

import { EN } from "./messages.ts";
import { LineQueue, spawnWorker } from "./worker-process.ts";

export type WakeHandle = {
  stop: () => void;
  score: (pcm: Buffer) => Promise<number[]>;
  suspend: () => Promise<void>;
};

export async function startWake(
  spawnWake: () => { child: ChildProcess; lines: LineQueue } = () => spawnWorker("scripts/wake-worker.py"),
): Promise<WakeHandle> {
  const { child, lines } = spawnWake();
  let readySeen = false;
  const wakeClosed = (): void => {
    if (!readySeen) lines.push("{\"op\":\"error\"}");
  };
  child.on("error", wakeClosed);
  child.on("close", wakeClosed);
  const ready = JSON.parse(await lines.next()) as { op?: string };
  readySeen = ready.op === "ready";
  if (ready.op !== "ready") {
    child.kill();
    throw new Error(EN.wakeMissing);
  }
  return {
    stop(): void {
      child.kill();
    },
    async score(pcm: Buffer): Promise<number[]> {
      child.stdin?.write(`${JSON.stringify({ op: "score", pcmBase64: pcm.toString("base64") })}\n`);
      const response = JSON.parse(await lines.next()) as { values?: unknown };
      if (!Array.isArray(response.values)) return [];
      return response.values.filter((value): value is number => typeof value === "number");
    },
    async suspend(): Promise<void> {
      child.stdin?.write(`${JSON.stringify({ op: "reset" })}\n`);
      await lines.next();
    },
  };
}
