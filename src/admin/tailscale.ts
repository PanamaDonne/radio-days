import { spawn } from "node:child_process";
import { isIP } from "node:net";

import { unwrapPeer } from "./bind.ts";

const TAILSCALE_ENV = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "TZ",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_RUNTIME_DIR",
] as const;

export function envForTailscale(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { NODE_ENV: env.NODE_ENV ?? "production" };
  for (const name of TAILSCALE_ENV) {
    const value = env[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

export async function tailscaleWhois(peer: string, env: NodeJS.ProcessEnv): Promise<unknown> {
  const address = unwrapPeer(peer);
  if (isIP(address) === 0) return null;
  const output = await runTailscale(["whois", "--json", address], env);
  return parseJson(output);
}

export async function tailscaleServeStatus(env: NodeJS.ProcessEnv): Promise<unknown> {
  return parseJson(await runTailscale(["serve", "status", "--json"], env));
}

function parseJson(output: string | null): unknown {
  if (output === null || output.length === 0) return null;
  try {
    return JSON.parse(output) as unknown;
  } catch {
    return null;
  }
}

function runTailscale(args: readonly string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  const childEnv = envForTailscale(env);
  return new Promise((resolve) => {
    const stdout: Buffer[] = [];
    let size = 0;
    const child = spawn("tailscale", args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: childEnv,
      timeout: 3_000,
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1_000_000) {
        child.kill();
        return;
      }
      stdout.push(chunk);
    });
    child.stderr?.on("data", () => undefined);
    child.once("error", () => resolve(null));
    child.once("close", (code) => {
      if (code !== 0) resolve(null);
      else resolve(Buffer.concat(stdout).toString("utf8"));
    });
  });
}
