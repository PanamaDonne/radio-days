import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { householdExtras } from "./household.ts";
import { isLocalModelBaseUrl } from "./local-url.ts";
import { EN } from "./messages.ts";
import {
  QUALITY_CASES,
  compareQualityRuns,
  formatQualityComparison,
  formatQualityRun,
  qualityRunPassed,
  readQualityRun,
  runQualityEval,
  writeQualityRun,
  type QualityCase,
  type TurnTrace,
} from "./quality-eval.ts";
import { traceQualityTurn } from "./quality-eval-turn.ts";
import { openSearchSession, webSearchTerms, type SearchHit } from "./web-search.ts";

const RESULT_DIR = "eval-results";
const EVAL_WEB_GAP_MS = 4_000;

export type QualityCommandDeps = {
  cases?: readonly QualityCase[];
  ask?: (item: QualityCase) => Promise<TurnTrace>;
  referenceSearch?: (utterance: string) => Promise<readonly SearchHit[]>;
  resultDir?: string;
  wait?: (ms: number) => Promise<void>;
};

export async function runQualityCommand(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  deps: QualityCommandDeps = {},
): Promise<number> {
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
  const cases = deps.cases ?? QUALITY_CASES;
  if (cases.length === 0) {
    process.stderr.write("The eval case list is empty.\n");
    return 1;
  }
  const startedAt = new Date().toISOString();
  const model = (env.RADIO_DAYS_MODEL ?? "").trim();
  const dataDir = resolve("data");
  const protectedText = householdExtras(dataDir, env).protectedText;
  const search = openSearchSession(env, fetch);
  const liveAsk = (item: QualityCase) =>
    traceQualityTurn({
      item,
      env,
      fetchImpl: fetch,
      search,
      protectedText,
    });
  const wait = deps.wait ?? (deps.ask === undefined ? waitForEvalGap : async () => {});
  const run = await runQualityEval({
    startedAt,
    model,
    cases,
    referenceSearch:
      deps.referenceSearch ??
      (async (utterance) => {
        const query = webSearchTerms(utterance);
        if (query.length === 0) return [];
        const found = await search.search(query);
        if (!found.ok) return [];
        return found.hits;
      }),
    ask: paceQualityAsks(deps.ask ?? liveAsk, wait),
  });
  let written: string;
  try {
    written = writeQualityRun(resolve(deps.resultDir ?? RESULT_DIR), run);
  } catch {
    process.stderr.write("The result file could not be written.\n");
    return 1;
  }
  process.stdout.write(`${formatQualityRun(run)}\nWrote ${written}\n`);
  return qualityRunPassed(run) ? 0 : 1;
}

function caseSearchesWeb(item: QualityCase): boolean {
  switch (item.answer) {
    case "search-play":
    case "untrusted-search":
    case "not-found":
      return true;
    case "volume":
    case "stop":
    case "refuse-url":
      return false;
    default: {
      const unreachable: never = item.answer;
      return unreachable;
    }
  }
}

function paceQualityAsks(
  ask: (item: QualityCase) => Promise<TurnTrace>,
  wait: (ms: number) => Promise<void>,
): (item: QualityCase) => Promise<TurnTrace> {
  let leaveGap = false;
  return async (item) => {
    if (leaveGap) await wait(EVAL_WEB_GAP_MS);
    leaveGap = caseSearchesWeb(item);
    return ask(item);
  };
}

function waitForEvalGap(ms: number): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms);
  });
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
