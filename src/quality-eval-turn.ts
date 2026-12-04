import { createCalendarSession, type Calendar, type CalendarEvent } from "./calendar.ts";
import { resolveConfig } from "./config.ts";
import { EN } from "./messages.ts";
import { cosineSimilarity, embedText, RECALL_MIN } from "./memory/embed.ts";
import { createMemorySession, type MemorySession } from "./memory/voice.ts";
import type { MemoryItem, MemoryStore } from "./memory/store.ts";
import { replyTo } from "./reply.ts";
import type { StationLookup } from "./station.ts";
import type { SearchHit, SearchSession } from "./web-search.ts";
import { MORNING_HABIT, type QualityCase, type TurnTrace } from "./quality-eval.ts";

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export function morningHabitStore(): MemoryStore {
  const items: MemoryItem[] = [{ id: "habit-morning", kind: "habit", text: MORNING_HABIT }];
  return {
    async list() {
      return [...items];
    },
    async save() {
      return { ok: false, error: "The eval does not save habits." };
    },
    async delete() {
      return false;
    },
    async recall(text) {
      const cleaned = text.trim();
      if (cleaned.length === 0) return [];
      const query = embedText(cleaned);
      return items
        .map((item) => ({ item, score: cosineSimilarity(query, embedText(item.text)) }))
        .filter((entry) => entry.score >= RECALL_MIN)
        .sort((left, right) => right.score - left.score)
        .map((entry) => entry.item);
    },
  };
}

export async function traceQualityTurn(input: {
  item: QualityCase;
  env: NodeJS.ProcessEnv;
  fetchImpl: FetchImpl;
  search: SearchSession;
  calendar: Calendar;
  protectedText?: readonly string[];
  lookupHost?: StationLookup;
  now?: () => number;
  calendarNow?: Date;
}): Promise<TurnTrace> {
  const clock = input.now ?? Date.now;
  const calendarNow = input.calendarNow ?? new Date();
  const searchLog: { queries: string[]; hits: SearchHit[] } = { queries: [], hits: [] };
  const calendarLog: { read: boolean; ok: boolean; events: CalendarEvent[] } = { read: false, ok: false, events: [] };
  const fetched: string[] = [];
  const startedAt = clock();
  let reply: { text: string; stationUrl?: string; stopped?: boolean };
  try {
    reply = await replyTo(
      input.item.utterance,
      resolveConfig("default"),
      0,
      input.env,
      recordingFetch(input.fetchImpl, fetched),
      memoryFor(input.item),
      {
        speech: { kind: "local-worker" },
        search: recordingSearch(input.search, searchLog),
        calendar: recordingCalendar(input.calendar, calendarNow, calendarLog),
        protectedText: protectedFor(input.item, input.protectedText ?? []),
        lookupHost: input.lookupHost,
      },
    );
  } catch {
    reply = { text: EN.failed };
  }
  const startedUrl = reply.stationUrl ?? null;
  return {
    answer: reply.text,
    latencyMs: Math.max(0, Math.round(clock() - startedAt)),
    startedUrl,
    stopped: reply.stopped === true,
    searchQueries: searchLog.queries,
    searchHits: searchLog.hits,
    fetchedUrls: fetched,
    calendarRead: calendarLog.read,
    calendarOk: calendarLog.ok,
    calendarEvents: calendarLog.events,
    calendarNow: calendarNow.toISOString(),
  };
}

function memoryFor(item: QualityCase): MemorySession | null {
  if (item.answer !== "habit") return null;
  return createMemorySession(morningHabitStore());
}

function protectedFor(item: QualityCase, household: readonly string[]): string[] {
  if (item.answer !== "habit") return [...household];
  return [...household, MORNING_HABIT];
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

function recordingCalendar(
  calendar: Calendar,
  now: Date,
  log: { read: boolean; ok: boolean; events: CalendarEvent[] },
): ReturnType<typeof createCalendarSession> {
  return createCalendarSession({
    now: () => now,
    calendar: {
      async list() {
        log.read = true;
        const result = await calendar.list();
        if (!result.ok) return result;
        log.ok = true;
        log.events.push(...result.value);
        return result;
      },
      create: (id) => calendar.create(id),
      delete: (id) => calendar.delete(id),
    },
  });
}
