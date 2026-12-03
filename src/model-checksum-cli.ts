import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { CHECKSUM_MISMATCH, verifyDownloadedModels } from "./model-checksum.ts";

function main(): void {
  try {
    verifyDownloadedModels(resolve("."));
  } catch (error) {
    const message = error instanceof Error ? error.message : CHECKSUM_MISMATCH;
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}

const entry = process.argv[1] ?? "";
if (entry.length > 0 && import.meta.url === pathToFileURL(resolve(entry)).href) main();
