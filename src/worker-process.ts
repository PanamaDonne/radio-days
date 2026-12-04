import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

import { envForSpeechWorker } from "./worker-env.ts";

export function pythonBin(exists: (path: string) => boolean = existsSync, cwd = process.cwd()): string {
  const local = resolve(cwd, ".venv/bin/python3");
  return exists(local) ? local : "python3";
}

export class LineQueue {
  private readonly lines: string[] = [];
  private readonly waiters: Array<(line: string) => void> = [];

  constructor(child: ChildProcess) {
    if (child.stdout === null) return;
    createInterface({ input: child.stdout }).on("line", (line) => {
      this.push(line);
    });
  }

  push(line: string): void {
    const waiter = this.waiters.shift();
    if (waiter !== undefined) waiter(line);
    else this.lines.push(line);
  }

  next(): Promise<string> {
    const existing = this.lines.shift();
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise((resolveNext) => {
      this.waiters.push(resolveNext);
    });
  }
}

export function discardStderr(child: ChildProcess): void {
  child.stderr?.resume();
}

export function spawnWorker(
  script: string,
  overlay: NodeJS.ProcessEnv = {},
): { child: ChildProcess; lines: LineQueue } {
  const child = spawn(pythonBin(), ["-u", script], {
    stdio: ["pipe", "pipe", "pipe"],
    env: envForSpeechWorker(process.env, overlay),
  });
  discardStderr(child);
  return { child, lines: new LineQueue(child) };
}
