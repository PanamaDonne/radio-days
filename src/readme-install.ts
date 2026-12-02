import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { envForLocalModels } from "./worker-env.ts";

export const README_INSTALL_MISSING = "The README install steps are missing.";

export function readmeInstallCommands(markdown: string): string[] {
  const from = markdown.indexOf("From a clean checkout");
  const fence = from < 0 ? -1 : markdown.indexOf("```sh\n", from);
  const end = fence < 0 ? -1 : markdown.indexOf("\n```", fence + 6);
  if (from < 0 || fence < 0 || end < 0) throw new Error(README_INSTALL_MISSING);
  return markdown
    .slice(fence + 6, end)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

function main(): void {
  const commands = readmeInstallCommands(readFileSync(resolve("README.md"), "utf8"));
  for (const command of commands) {
    const child = spawnSync(command, {
      shell: true,
      stdio: "inherit",
      env: envForLocalModels(process.env),
    });
    if (child.status !== 0) {
      process.exitCode = child.status === null ? 1 : child.status;
      return;
    }
  }
}

const entry = process.argv[1] ?? "";
if (entry.length > 0 && import.meta.url === pathToFileURL(resolve(entry)).href) main();
