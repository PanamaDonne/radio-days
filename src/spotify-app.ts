import { spawn } from "node:child_process";

import { envForLocalModels } from "./worker-env.ts";

export type SpotifyPlay = {
  text: string;
  subject: { title: string; artist: string };
};

export type SpotifyApp = {
  running(): Promise<boolean>;
  play?(utterance: string): Promise<SpotifyPlay | null>;
};

export type SpotifyCommandResult = {
  code: number | null;
  stdout: string;
};

export type SpotifySpawn = (
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) => Promise<SpotifyCommandResult>;

const STDOUT_CAP = 32;

function spotifyRunningCommand(): { command: string; args: string[] } {
  return { command: "osascript", args: ["-e", 'application "Spotify" is running'] };
}

export function localSpotifyApp(env: NodeJS.ProcessEnv, spawnImpl?: SpotifySpawn): SpotifyApp {
  return {
    running() {
      return spotifyAppIsRunning(env, spawnImpl);
    },
  };
}

export async function spotifyAppIsRunning(
  env: NodeJS.ProcessEnv,
  spawnImpl: SpotifySpawn = spawnSpotifyCommand,
): Promise<boolean> {
  const launch = spotifyRunningCommand();
  try {
    const result = await spawnImpl(launch.command, launch.args, envForLocalModels(env));
    return result.code === 0 && result.stdout.trim() === "true";
  } catch {
    return false;
  }
}

function spawnSpotifyCommand(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<SpotifyCommandResult> {
  const childEnv = envForLocalModels(env);
  return new Promise((resolve) => {
    const stdout: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      resolve({ code, stdout: Buffer.concat(stdout).toString("utf8") });
    };
    const child = spawn(command, [...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: childEnv,
      timeout: 3_000,
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > STDOUT_CAP) {
        stdout.length = 0;
        child.kill();
        finish(null);
        return;
      }
      stdout.push(chunk);
    });
    child.stderr?.on("data", () => undefined);
    child.once("error", () => finish(null));
    child.once("close", (code) => finish(code));
  });
}
