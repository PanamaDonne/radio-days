import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { dataKeyFromEnv } from "./admin/crypto.ts";
import { loadAdminState } from "./admin/store.ts";
import {
  hostNeedsResolution,
  isLocalModelBaseUrl,
  normalizeHost,
  resolvedAddressesAreLocal,
  resolvedAddressesAreLoopback,
} from "./local-url.ts";
import { scrubError } from "./secrets.ts";

export const CALENDAR_TIMEOUT_MS = 15_000;
export const CALENDAR_SPOKEN_LIMIT = 10;

export type CalendarEvent = {
  id: string;
  title: string;
  start: string;
  end: string;
  location: string;
  description: string;
  invitation: boolean;
};

export type CalendarFailureReason = "remote" | "key" | "failed" | "unconfigured";

export type CalendarResult<T> = { ok: true; value: T } | { ok: false; reason: CalendarFailureReason };

export type Calendar = {
  list(): Promise<CalendarResult<readonly CalendarEvent[]>>;
  create(id: string): Promise<CalendarResult<true>>;
  delete(id: string): Promise<CalendarResult<true>>;
};

export type CalendarAction = "create" | "delete";

export type PendingCalendarAction = {
  action: CalendarAction;
  id: string;
};

export type CalendarConnection = {
  url: string;
  token: string;
};

export const CALENDAR_LOG = {
  read: "calendar-read",
  empty: "calendar-empty",
  createAsked: "calendar-create-asked",
  deleteAsked: "calendar-delete-asked",
  created: "calendar-created",
  deleted: "calendar-deleted",
  refused: "calendar-refused",
  remote: "calendar-remote",
  failed: "calendar-failed",
  unconfigured: "calendar-unconfigured",
} as const;

export type CalendarLogLine = (typeof CALENDAR_LOG)[keyof typeof CALENDAR_LOG];

export type CalendarSession = {
  calendar: Calendar;
  pending: PendingCalendarAction | null;
  now: () => Date;
  log: (line: CalendarLogLine) => void;
};

export type CalendarCommand =
  | { type: "read" }
  | { type: "propose"; action: CalendarAction; id: string }
  | { type: "confirm" }
  | { type: "deny" }
  | { type: "none" };

export type SpokenCalendar = {
  text: string;
  calledModel: boolean;
  usedTokens: number;
};

export const SV = {
  empty: "Det finns inget i kalendern idag.",
  askCreate: "Ska jag lägga till händelsen?",
  askDelete: "Ska jag radera händelsen?",
  created: "Jag lade till händelsen.",
  deleted: "Jag raderade händelsen.",
  refused: "Jag ändrade inte kalendern.",
  remote: "Kalendern stannar hemma.",
  keyOnLan: "Kalendernyckeln skickas bara krypterat på hemmanätet.",
  failed: "Jag kunde inte läsa kalendern.",
  unconfigured: "Kalendern är inte kopplad.",
} as const;

const EVENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const STOCKHOLM = "Europe/Stockholm";
const CALENDAR_TOPIC = /\b(kalender|kalendern|calendar|schedule|händelsen|händelse|händelser|event|events)\b|morgonsändning|morning broadcast/i;
const CALENDAR_READ = /\b(kalender|kalendern|calendar|schedule)\b|morgonsändning|morning broadcast/i;
const YES_WORD = /\b(ja|yes)\b/i;
const ANSWER_WORD = /\b(ja|yes|nej|no)\b/i;
const ADD_WORD = /\b(skapa|boka|add|create)\b|\blägg till\b/i;
const DELETE_WORD = /\b(radera|delete)\b|\bta bort\b/i;
const CALENDAR_NOUN = /\b(händelsen|händelse|händelser|kalendern|kalender|event|events|calendar|schedule)\b/i;
const CREATE_REQUEST = /^(?:lägg till|skapa|boka|add|create) (?:händelsen|händelse|event) ([A-Za-z0-9_-]{1,64})$/i;
const DELETE_REQUEST = /^(?:radera|ta bort|delete) (?:händelsen|händelse|event) ([A-Za-z0-9_-]{1,64})$/i;
const MEMORY_REQUEST = /^(?:remember|forget|change|update|edit)\b/i;
const SEARCH_REQUEST = /\b(?:search|look up|sök)\b/i;

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;
type LookupHost = (hostname: string) => Promise<readonly string[]>;

const UNCONFIGURED: Calendar = {
  async list() {
    return { ok: false, reason: "unconfigured" };
  },
  async create() {
    return { ok: false, reason: "unconfigured" };
  },
  async delete() {
    return { ok: false, reason: "unconfigured" };
  },
};

export function calendarConnectionForHouse(dir: string, env: NodeJS.ProcessEnv): CalendarConnection | null {
  try {
    const state = loadAdminState(dir, dataKeyFromEnv(env));
    if (state.calendarUrl.trim().length === 0) return null;
    return { url: state.calendarUrl, token: state.calendarToken };
  } catch {
    return null;
  }
}

export function createCalendarSession(input: {
  calendar: Calendar;
  now?: () => Date;
  log?: (line: CalendarLogLine) => void;
}): CalendarSession {
  return {
    calendar: input.calendar,
    pending: null,
    now: input.now ?? (() => new Date()),
    log: input.log ?? (() => undefined),
  };
}

export function openCalendarSession(
  env: NodeJS.ProcessEnv,
  fetchImpl: FetchImpl,
  options: { lookupHost?: LookupHost; now?: () => Date; connection?: CalendarConnection | null } = {},
): CalendarSession {
  const chosen = chosenConnection(env, options.connection);
  const calendar =
    chosen.url.trim().length === 0
      ? UNCONFIGURED
      : httpCalendar(chosen.url, chosen.token, fetchImpl, options.lookupHost ?? defaultLookup);
  return createCalendarSession({ calendar, now: options.now });
}

export function interpretCalendar(utterance: string, pending: PendingCalendarAction | null): CalendarCommand {
  const bare = spokenLine(utterance);
  if (MEMORY_REQUEST.test(bare) || SEARCH_REQUEST.test(bare)) return { type: "none" };
  if (!CALENDAR_TOPIC.test(bare)) {
    if (pending !== null && ANSWER_WORD.test(bare)) return { type: "deny" };
    return { type: "none" };
  }
  if (pending !== null && confirmsCalendarAction(bare, pending.action)) return { type: "confirm" };
  const create = CREATE_REQUEST.exec(bare);
  const createId = create?.[1];
  if (createId !== undefined) return { type: "propose", action: "create", id: createId };
  const remove = DELETE_REQUEST.exec(bare);
  const removeId = remove?.[1];
  if (removeId !== undefined) return { type: "propose", action: "delete", id: removeId };
  if (ADD_WORD.test(bare) || DELETE_WORD.test(bare) || (YES_WORD.test(bare) && CALENDAR_NOUN.test(bare))) {
    return { type: "deny" };
  }
  if (CALENDAR_READ.test(bare)) return { type: "read" };
  return { type: "none" };
}

const CREATE_YES = /^(?:ja, (?:lägg till|skapa|boka) händelsen|yes, (?:add|create) the event)$/i;
const DELETE_YES = /^(?:ja, (?:radera|ta bort) händelsen|yes, delete the event)$/i;

export function confirmsCalendarAction(utterance: string, action: CalendarAction): boolean {
  const bare = spokenLine(utterance);
  switch (action) {
    case "create":
      return CREATE_YES.test(bare);
    case "delete":
      return DELETE_YES.test(bare);
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

function spokenLine(utterance: string): string {
  return utterance.trim().replace(/\s+/g, " ").replace(/[.!?]+$/g, "").trim();
}

export function releasePendingCalendar(session: CalendarSession): void {
  if (session.pending === null) return;
  session.pending = null;
  session.log(CALENDAR_LOG.refused);
}

export function stockholmDate(instant: Date): string {
  return datePart(instant, "year") + "-" + datePart(instant, "month") + "-" + datePart(instant, "day");
}

export function morningCalendarSpeech(events: readonly CalendarEvent[], now: Date): string {
  const day = stockholmDate(now);
  const today = events
    .filter((event) => eventOnDay(event, day))
    .slice()
    .sort((left, right) => left.start.localeCompare(right.start) || left.id.localeCompare(right.id));
  if (today.length === 0) return SV.empty;
  const shown = today.slice(0, CALENDAR_SPOKEN_LIMIT);
  const lines = shown.map((event) => eventLine(event));
  const more = today.length > shown.length ? " Det finns fler händelser." : "";
  return `${countLine(today.length)} ${lines.join(" ")}${more}`;
}

export async function answerCalendar(input: {
  command: Exclude<CalendarCommand, { type: "none" }>;
  usedTokens: number;
  session: CalendarSession;
}): Promise<SpokenCalendar> {
  switch (input.command.type) {
    case "read":
      return readToday(input.session, input.usedTokens);
    case "propose":
      return proposeCalendar(input.session, input.command.action, input.command.id, input.usedTokens);
    case "confirm":
      return confirmCalendar(input.session, input.usedTokens);
    case "deny":
      return denyCalendar(input.session, input.usedTokens);
    default: {
      const unreachable: never = input.command;
      return unreachable;
    }
  }
}

async function readToday(session: CalendarSession, usedTokens: number): Promise<SpokenCalendar> {
  releasePendingCalendar(session);
  const listed = await session.calendar.list();
  if (!listed.ok) return fail(session, listed.reason, usedTokens, true);
  const text = morningCalendarSpeech(listed.value, session.now());
  session.log(text === SV.empty ? CALENDAR_LOG.empty : CALENDAR_LOG.read);
  return speak(text, usedTokens);
}

function proposeCalendar(session: CalendarSession, action: CalendarAction, id: string, usedTokens: number): SpokenCalendar {
  if (!EVENT_ID.test(id)) return denyCalendar(session, usedTokens);
  releasePendingCalendar(session);
  session.pending = { action, id };
  switch (action) {
    case "create":
      session.log(CALENDAR_LOG.createAsked);
      return speak(SV.askCreate, usedTokens);
    case "delete":
      session.log(CALENDAR_LOG.deleteAsked);
      return speak(SV.askDelete, usedTokens);
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

async function confirmCalendar(session: CalendarSession, usedTokens: number): Promise<SpokenCalendar> {
  const pending = session.pending;
  session.pending = null;
  if (pending === null) {
    session.log(CALENDAR_LOG.refused);
    return speak(SV.refused, usedTokens);
  }
  const result = pending.action === "create" ? await session.calendar.create(pending.id) : await session.calendar.delete(pending.id);
  if (!result.ok) return fail(session, result.reason, usedTokens, false);
  switch (pending.action) {
    case "create":
      session.log(CALENDAR_LOG.created);
      return speak(SV.created, usedTokens);
    case "delete":
      session.log(CALENDAR_LOG.deleted);
      return speak(SV.deleted, usedTokens);
    default: {
      const unreachable: never = pending.action;
      return unreachable;
    }
  }
}

function denyCalendar(session: CalendarSession, usedTokens: number): SpokenCalendar {
  session.pending = null;
  session.log(CALENDAR_LOG.refused);
  return speak(SV.refused, usedTokens);
}

function fail(session: CalendarSession, reason: CalendarFailureReason, usedTokens: number, reading: boolean): SpokenCalendar {
  switch (reason) {
    case "remote":
      session.log(CALENDAR_LOG.remote);
      return speak(SV.remote, usedTokens);
    case "key":
      session.log(CALENDAR_LOG.remote);
      return speak(SV.keyOnLan, usedTokens);
    case "unconfigured":
      session.log(CALENDAR_LOG.unconfigured);
      return speak(SV.unconfigured, usedTokens);
    case "failed":
      session.log(CALENDAR_LOG.failed);
      return speak(reading ? SV.failed : SV.refused, usedTokens);
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
}

function eventLine(event: CalendarEvent): string {
  const title = clip(event.title, 80, "namnlös");
  const place = clip(event.location, 80, "");
  const where = place.length > 0 ? ` Plats: ${place}.` : "";
  const kind = event.invitation ? "Inbjudan" : "Händelse";
  return `${kind} ${event.id}, ${whenOf(event)}, ${title}.${where}`;
}

function whenOf(event: CalendarEvent): string {
  if (DATE_ONLY.test(event.start.trim())) return "heldag";
  const parsed = Date.parse(event.start);
  if (Number.isNaN(parsed)) return "okänd tid";
  return `klockan ${stockholmClock(new Date(parsed))}`;
}

function countLine(count: number): string {
  return count === 1 ? "Du har 1 händelse idag." : `Du har ${count} händelser idag.`;
}

function eventOnDay(event: CalendarEvent, day: string): boolean {
  const start = dayOf(event.start);
  if (start === null || day.length === 0) return false;
  const endRaw = event.end.trim();
  if (DATE_ONLY.test(event.start.trim()) && DATE_ONLY.test(endRaw)) {
    const end = dayOf(endRaw);
    if (end === null) return false;
    if (end === start) return start === day;
    return start <= day && day < end;
  }
  if (start === day) return true;
  const end = dayOf(endRaw);
  if (end === null) return false;
  return start < day && day <= end;
}

function dayOf(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const dateOnly = DATE_ONLY.exec(trimmed);
  if (dateOnly !== null) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!validDate(year, month, day)) return null;
    return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`;
  }
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return null;
  const zoned = stockholmDate(new Date(parsed));
  return zoned.length === 0 ? null : zoned;
}

function validDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

function stockholmClock(instant: Date): string {
  let hour = datePart(instant, "hour");
  if (hour === "24") hour = "00";
  return `${hour}:${datePart(instant, "minute")}`;
}

function datePart(instant: Date, type: "year" | "month" | "day" | "hour" | "minute"): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: STOCKHOLM,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  return parts.find((part) => part.type === type)?.value ?? "";
}

function clip(value: string, max: number, fallback: string): string {
  let spaced = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    spaced += code >= 32 && code !== 127 ? char : " ";
  }
  const cleaned = spaced.replace(/\s+/g, " ").trim();
  if (cleaned.length === 0) return fallback;
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, max).trim()}…`;
}

function speak(text: string, usedTokens: number): SpokenCalendar {
  return { text, calledModel: false, usedTokens };
}

function chosenConnection(env: NodeJS.ProcessEnv, connection: CalendarConnection | null | undefined): CalendarConnection {
  if (connection !== undefined && connection !== null && connection.url.trim().length > 0) {
    return { url: connection.url, token: connection.token };
  }
  return { url: env.RADIO_DAYS_CALENDAR_URL ?? "", token: env.RADIO_DAYS_CALENDAR_TOKEN ?? "" };
}

async function defaultLookup(hostname: string): Promise<readonly string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

type Prepared = { ok: true; endpoint: URL; addresses: readonly string[] } | { ok: false; reason: "remote" | "key" };

async function prepareHome(baseUrl: string, token: string, lookupHost: LookupHost): Promise<Prepared> {
  let endpoint: URL;
  try {
    endpoint = new URL(baseUrl.trim());
  } catch {
    return { ok: false, reason: "remote" };
  }
  if (!isLocalModelBaseUrl(endpoint.toString())) return { ok: false, reason: "remote" };

  let addresses: readonly string[];
  if (hostNeedsResolution(endpoint.hostname)) {
    try {
      addresses = await lookupHost(endpoint.hostname);
    } catch {
      return { ok: false, reason: "remote" };
    }
    if (!resolvedAddressesAreLocal(addresses)) return { ok: false, reason: "remote" };
    const pinned = addresses[0];
    if (pinned === undefined) return { ok: false, reason: "remote" };
    endpoint.hostname = isIP(pinned) === 6 ? `[${pinned}]` : pinned;
  } else {
    addresses = [normalizeHost(endpoint.hostname)];
    if (!resolvedAddressesAreLocal(addresses)) return { ok: false, reason: "remote" };
  }

  endpoint.search = "";
  endpoint.hash = "";
  endpoint.username = "";
  endpoint.password = "";
  if (token.trim().length > 0 && endpoint.protocol !== "https:" && !resolvedAddressesAreLoopback(addresses)) {
    return { ok: false, reason: "key" };
  }
  return { ok: true, endpoint, addresses };
}

function httpCalendar(baseUrl: string, token: string, fetchImpl: FetchImpl, lookupHost: LookupHost): Calendar {
  return {
    list: async () => {
      const prepared = await prepareHome(baseUrl, token, lookupHost);
      if (!prepared.ok) return prepared;
      const response = await requestCalendar(prepared.endpoint, "events", "GET", token, fetchImpl);
      if (!response.ok) return response;
      let payload: unknown;
      try {
        payload = await response.response.json();
      } catch (error) {
        void scrubError(error, [token], SV.failed);
        return { ok: false, reason: "failed" };
      }
      return { ok: true, value: readEvents(payload) };
    },
    create: (id) => writeCalendar(baseUrl, token, id, "create", fetchImpl, lookupHost),
    delete: (id) => writeCalendar(baseUrl, token, id, "delete", fetchImpl, lookupHost),
  };
}

async function writeCalendar(
  baseUrl: string,
  token: string,
  id: string,
  action: CalendarAction,
  fetchImpl: FetchImpl,
  lookupHost: LookupHost,
): Promise<CalendarResult<true>> {
  if (!EVENT_ID.test(id)) return { ok: false, reason: "failed" };
  const prepared = await prepareHome(baseUrl, token, lookupHost);
  if (!prepared.ok) return prepared;
  const response = await requestCalendar(prepared.endpoint, `events/${id}/${action}`, "POST", token, fetchImpl);
  if (!response.ok) return response;
  await response.response.body?.cancel().catch(() => undefined);
  return { ok: true, value: true };
}

async function requestCalendar(
  endpoint: URL,
  suffix: string,
  method: "GET" | "POST",
  token: string,
  fetchImpl: FetchImpl,
): Promise<{ ok: true; response: Response } | { ok: false; reason: "remote" | "failed" }> {
  const url = new URL(endpoint.toString());
  const path = url.pathname.replace(/\/$/, "");
  url.pathname = `${path}/${suffix}`;
  const secret = token.trim();
  const headers: Record<string, string> = {};
  if (method === "POST") headers["content-type"] = "application/json";
  if (secret.length > 0) headers.authorization = `Bearer ${secret}`;
  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method,
      headers,
      body: method === "POST" ? "{}" : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(CALENDAR_TIMEOUT_MS),
    });
  } catch (error) {
    void scrubError(error, [secret], SV.failed);
    return { ok: false, reason: "failed" };
  }
  if ((response.status >= 300 && response.status < 400) || (response.url !== "" && !isLocalModelBaseUrl(response.url))) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, reason: "remote" };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, reason: "failed" };
  }
  return { ok: true, response };
}

function readEvents(payload: unknown): CalendarEvent[] {
  const rows = Array.isArray(payload) ? payload : record(payload)?.events;
  if (!Array.isArray(rows)) return [];
  const events: CalendarEvent[] = [];
  for (const row of rows) {
    const event = readEvent(row);
    if (event !== null) events.push(event);
  }
  return events;
}

function readEvent(row: unknown): CalendarEvent | null {
  const value = record(row);
  if (value === null) return null;
  if (typeof value.id !== "string" || !EVENT_ID.test(value.id)) return null;
  return {
    id: value.id,
    title: typeof value.title === "string" ? value.title : "",
    start: typeof value.start === "string" ? value.start : "",
    end: typeof value.end === "string" ? value.end : "",
    location: typeof value.location === "string" ? value.location : "",
    description: typeof value.description === "string" ? value.description : "",
    invitation: value.invitation === true,
  };
}

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) out[key] = entry;
  return out;
}
