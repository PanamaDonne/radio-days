import { resolveConfig } from "./config.ts";
import { EN } from "./messages.ts";
import type { PlaybackSetup } from "./playback.ts";
import { replyTo, type Hear } from "./reply.ts";
import type { StationLookup } from "./station.ts";
import type { SearchHit, SearchSession } from "./web-search.ts";
import type { QualityCase, TurnTrace } from "./quality-eval.ts";

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export async function traceQualityTurn(input: {
  item: QualityCase;
  env: NodeJS.ProcessEnv;
  fetchImpl: FetchImpl;
  search: SearchSession;
  protectedText?: readonly string[];
  lookupHost?: StationLookup;
  playback?: PlaybackSetup;
  now?: () => number;
  hear?: Hear;
}): Promise<TurnTrace> {
  const clock = input.now ?? Date.now;
  const searchLog: { queries: string[]; hits: SearchHit[] } = { queries: [], hits: [] };
  const fetched: string[] = [];
  const startedAt = clock();
  let reply: { text: string; stationUrl?: string; startedUrl?: string; stopped?: boolean };
  try {
    reply = await replyTo(
      input.item.utterance,
      resolveConfig("default"),
      0,
      input.env,
      recordingFetch(input.fetchImpl, fetched),
      {
        speech: { kind: "local-worker" },
        search: recordingSearch(input.search, searchLog),
        protectedText: input.protectedText ?? [],
        lookupHost: input.lookupHost,
        playback: input.playback,
        hear: input.hear,
      },
    );
  } catch {
    reply = { text: EN.failed };
  }
  const startedUrl = reply.startedUrl ?? reply.stationUrl ?? null;
  return {
    answer: reply.text,
    latencyMs: Math.max(0, Math.round(clock() - startedAt)),
    startedUrl,
    stopped: reply.stopped === true,
    searchQueries: searchLog.queries,
    searchHits: searchLog.hits,
    fetchedUrls: fetched,
  };
}

function recordingFetch(fetchImpl: FetchImpl, fetched: string[]): FetchImpl {
  return async (url, init) => {
    fetched.push(url);
    return fetchImpl(url, init);
  };
}

function recordingSearch(search: SearchSession, log: { queries: string[]; hits: SearchHit[] }): SearchSession {
  return {
    async search(query) {
      log.queries.push(query);
      const result = await search.search(query);
      if (result.ok) log.hits.push(...result.hits);
      return result;
    },
  };
}
