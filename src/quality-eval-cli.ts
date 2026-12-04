import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { calendarConnectionForHouse, openCalendarSession } from "./calendar.ts";
import { householdExtras } from "./household.ts";
import { isLocalModelBaseUrl } from "./local-url.ts";
import { EN } from "./messages.ts";
import {
  compareQualityRuns,
  formatQualityComparison,
  formatQualityRun,
  readQualityRun,
  runQualityEval,
  writeQualityRun,
} from "./quality-eval.ts";
import { traceQualityTurn } from "./quality-eval-turn.ts";
import { openSearchSession, webSearchTerms } from "./web-search.ts";

const RESULT_DIR = "eval-results";

export async function runQualityCommand(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  if (argv[0] === "--compare") return compareCommand(argv[1], argv[2]);
  if (argv.length > 0) {
    process.stderr.write(`${EN.unknownArg}\n`);
    return 1;
  }
  const baseUrl = (env.RADIO_DAYS_PROVIDER_BASE_URL ?? "").trim();
  if (baseUrl.length > 0 && !isLocalModelBaseUrl(baseUrl)) {
    process.stderr.write(`${EN.modelRemote}\n`);
    return 1;
  }
  const searchUrl = (env.RADIO_DAYS_SEARCH_URL ?? "").trim();
  if (searchUrl.length > 0 && !isLocalModelBaseUrl(searchUrl)) {
    process.stderr.write(`${EN.webSearchRemote}\n`);
    return 1;
  }
  const startedAt = new Date().toISOString();
  const model = (env.RADIO_DAYS_MODEL ?? "").trim();
  const dataDir = resolve("data");
  const protectedText = householdExtras(dataDir, env).protectedText;
  const search = openSearchSession(env, fetch);
  const calendar = openCalendarSession(env, fetch, { connection: calendarConnectionForHouse(dataDir, env) }).calendar;
  const run = await runQualityEval({
    startedAt,
    model,
    referenceSearch: async (utterance) => {
      const query = webSearchTerms(utterance);
      if (query.length === 0) return [];
      const found = await search.search(query);
      if (!found.ok) return [];
      return found.hits;
    },
    ask: (item) =>
      traceQualityTurn({
        item,
        env,
        fetchImpl: fetch,
        search,
        calendar,
        protectedText,
        calendarNow: new Date(),
      }),
  });
  let written: string;
  try {
    written = writeQualityRun(resolve(RESULT_DIR), run);
  } catch {
    process.stderr.write("The result file could not be written.\n");
    return 1;
  }
  process.stdout.write(`${formatQualityRun(run)}\nWrote ${written}\n`);
  return 0;
}

function compareCommand(beforePath: string | undefined, afterPath: string | undefined): number {
  if (beforePath === undefined || afterPath === undefined) {
    process.stderr.write(`${EN.unknownArg}\n`);
    return 1;
  }
  const before = readQualityRun(beforePath);
  const after = readQualityRun(afterPath);
  if (before === null || after === null) {
    process.stderr.write("A result file could not be read.\n");
    return 1;
  }
  process.stdout.write(`${formatQualityComparison(compareQualityRuns(before, after))}\n`);
  return 0;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isDirectRun()) {
  runQualityCommand(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.stderr.write(`${EN.failed}\n`);
      process.exitCode = 1;
    },
  );
}
