import { isHouseAddress, isLocalModelBaseUrl } from "../local-url.ts";
import { ADMIN } from "./errors.ts";

export type MemoryItem = { id: string; text: string };
export type HabitItem = { id: string; text: string };
export type WatchItem = { id: string; text: string };
export type ReminderItem = { id: string; text: string; urgent: boolean };
export type StationItem = { id: string; name: string; url: string };

export type AdminState = {
  pairingKeyHash: string | null;
  wifiSsid: string;
  wifiPassword: string;
  calendarToken: string;
  calendarUrl: string;
  memories: MemoryItem[];
  habits: HabitItem[];
  autonomy: boolean;
  watches: WatchItem[];
  reminders: ReminderItem[];
  stations: StationItem[];
  morningBroadcast: string | null;
  eveningBroadcast: string | null;
};

export type PublicState = {
  wifi: { ssid: string; passwordSet: boolean } | null;
  pairingKeySet: boolean;
  calendarConfigured: boolean;
  calendarAddressSet: boolean;
  memories: MemoryItem[];
  habits: HabitItem[];
  autonomy: boolean;
  watches: WatchItem[];
  reminders: ReminderItem[];
  stations: StationItem[];
  morningBroadcast: string | null;
  eveningBroadcast: string | null;
};

const MAX_TEXT = 2_000;
const MAX_ITEMS = 100;

export function emptyState(): AdminState {
  return {
    pairingKeyHash: null,
    wifiSsid: "",
    wifiPassword: "",
    calendarToken: "",
    calendarUrl: "",
    memories: [],
    habits: [],
    autonomy: false,
    watches: [],
    reminders: [],
    stations: [],
    morningBroadcast: null,
    eveningBroadcast: null,
  };
}

export function publicState(state: AdminState): PublicState {
  return {
    wifi: state.wifiSsid.length > 0 ? { ssid: state.wifiSsid, passwordSet: state.wifiPassword.length > 0 } : null,
    pairingKeySet: state.pairingKeyHash !== null,
    calendarConfigured: state.calendarToken.length > 0 || state.calendarUrl.length > 0,
    calendarAddressSet: state.calendarUrl.length > 0,
    memories: state.memories.map((item) => ({ id: item.id, text: item.text })),
    habits: state.habits.map((item) => ({ id: item.id, text: item.text })),
    autonomy: state.autonomy,
    watches: state.watches.map((item) => ({ id: item.id, text: item.text })),
    reminders: state.reminders.map((item) => ({ id: item.id, text: item.text, urgent: item.urgent })),
    stations: state.stations.map((item) => ({ id: item.id, name: item.name, url: item.url })),
    morningBroadcast: state.morningBroadcast,
    eveningBroadcast: state.eveningBroadcast,
  };
}

export function requestsCloudFallback(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((entry) => requestsCloudFallback(entry));
  if (!isRecord(value)) return false;
  for (const [key, child] of Object.entries(value)) {
    if (key.replaceAll("_", "").toLowerCase() === "cloudfallback") return true;
    if (requestsCloudFallback(child)) return true;
  }
  return false;
}

export function broadcastDecision(value: string): "ok" | "quiet" | "invalid" {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (match === null) return "invalid";
  const hoursText = match[1];
  const minutesText = match[2];
  if (hoursText === undefined || minutesText === undefined) return "invalid";
  const total = Number(hoursText) * 60 + Number(minutesText);
  if (total >= 22 * 60 || total < 7 * 60) return "quiet";
  return "ok";
}

export function stationUrlAllowed(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username.length > 0 || url.password.length > 0) return false;
  if (url.hostname.length === 0) return false;
  return !isHouseAddress(url.hostname);
}

type Applied = { ok: true } | { ok: false; error: string };

export function applyAdminAction(
  state: AdminState,
  body: Record<string, unknown>,
  ids: (prefix: string) => string,
  hashPairingKey: (pairingKey: string) => string,
): { ok: true; state: AdminState } | { ok: false; error: string } {
  const action = body.action;
  if (typeof action !== "string") return { ok: false, error: ADMIN.refused };
  const next = cloneState(state);
  const applied = applyTo(next, action, body, ids, hashPairingKey);
  if (!applied.ok) return applied;
  return { ok: true, state: next };
}

function applyTo(
  state: AdminState,
  action: string,
  body: Record<string, unknown>,
  ids: (prefix: string) => string,
  hashPairingKey: (pairingKey: string) => string,
): Applied {
  switch (action) {
    case "save-wifi":
      return saveWifi(state, body);
    case "save-pairing":
      return savePairing(state, body, hashPairingKey);
    case "save-calendar":
      return saveCalendar(state, body);
    case "save-memory":
      return saveTextList(state.memories, body, () => ids("mem"));
    case "delete-memory":
      return deleteFrom(state.memories, body);
    case "save-habit":
      return saveHabit(state, body, () => ids("habit"));
    case "delete-habit":
      return deleteFrom(state.habits, body);
    case "set-autonomy":
      return setAutonomy(state, body);
    case "save-watch":
      return saveTextList(state.watches, body, () => ids("watch"));
    case "delete-watch":
      return deleteFrom(state.watches, body);
    case "save-reminder":
      return saveReminder(state, body, () => ids("rem"));
    case "delete-reminder":
      return deleteFrom(state.reminders, body);
    case "save-station":
      return saveStation(state, body, () => ids("station"));
    case "delete-station":
      return deleteFrom(state.stations, body);
    case "save-broadcast":
      return saveBroadcast(state, body);
    default:
      return { ok: false, error: ADMIN.refused };
  }
}

export function stateFromJson(value: unknown): AdminState {
  const empty = emptyState();
  if (!isRecord(value)) return empty;
  return {
    pairingKeyHash: optionalString(value.pairingKeyHash),
    wifiSsid: stringOrEmpty(value.wifiSsid),
    wifiPassword: stringOrEmpty(value.wifiPassword),
    calendarToken: stringOrEmpty(value.calendarToken),
    calendarUrl: stringOrEmpty(value.calendarUrl),
    memories: textItems(value.memories),
    habits: textItems(value.habits),
    autonomy: value.autonomy === true,
    watches: textItems(value.watches),
    reminders: reminderItems(value.reminders),
    stations: stationItems(value.stations),
    morningBroadcast: clockOrNull(value.morningBroadcast),
    eveningBroadcast: clockOrNull(value.eveningBroadcast),
  };
}

function saveWifi(state: AdminState, body: Record<string, unknown>): Applied {
  if (typeof body.ssid !== "string" || typeof body.password !== "string") return { ok: false, error: ADMIN.refused };
  const ssid = body.ssid.trim();
  if (ssid.length === 0 || ssid.length > 200 || body.password.length > 500) return { ok: false, error: ADMIN.refused };
  state.wifiSsid = ssid;
  state.wifiPassword = body.password;
  return { ok: true };
}

function savePairing(
  state: AdminState,
  body: Record<string, unknown>,
  hashPairingKey: (pairingKey: string) => string,
): Applied {
  if (typeof body.pairingKey !== "string") return { ok: false, error: ADMIN.refused };
  const pairingKey = body.pairingKey.trim();
  if (pairingKey.length === 0 || pairingKey.length > 256) return { ok: false, error: ADMIN.refused };
  state.pairingKeyHash = hashPairingKey(pairingKey);
  return { ok: true };
}

function saveCalendar(state: AdminState, body: Record<string, unknown>): Applied {
  if (typeof body.token !== "string" || body.token.length > 8_000) return { ok: false, error: ADMIN.refused };
  if ("url" in body) {
    if (typeof body.url !== "string" || body.url.length > 500) return { ok: false, error: ADMIN.refused };
    const url = body.url.trim();
    if (url.length > 0 && !isLocalModelBaseUrl(url)) return { ok: false, error: ADMIN.calendar };
    state.calendarUrl = url;
  }
  state.calendarToken = body.token.trim();
  return { ok: true };
}

function saveHabit(state: AdminState, body: Record<string, unknown>, id: () => string): Applied {
  if (body.consent !== true) return { ok: false, error: ADMIN.habit };
  return saveTextList(state.habits, body, id);
}

function setAutonomy(state: AdminState, body: Record<string, unknown>): Applied {
  if (body.enabled !== true && body.enabled !== false) return { ok: false, error: ADMIN.refused };
  state.autonomy = body.enabled;
  return { ok: true };
}

function saveReminder(state: AdminState, body: Record<string, unknown>, id: () => string): Applied {
  const text = textOf(body);
  if (typeof text !== "string") return { ok: false, error: ADMIN.refused };
  const urgent = body.urgent === true;
  if (typeof body.id === "string") {
    const found = state.reminders.find((item) => item.id === body.id);
    if (found === undefined) return { ok: false, error: ADMIN.refused };
    found.text = text;
    found.urgent = urgent;
    return { ok: true };
  }
  if (state.reminders.length >= MAX_ITEMS) return { ok: false, error: ADMIN.refused };
  state.reminders.push({ id: id(), text, urgent });
  return { ok: true };
}

function saveStation(state: AdminState, body: Record<string, unknown>, id: () => string): Applied {
  if (typeof body.name !== "string" || typeof body.url !== "string") return { ok: false, error: ADMIN.refused };
  const name = body.name.trim();
  const url = body.url.trim();
  if (name.length === 0 || name.length > 200) return { ok: false, error: ADMIN.refused };
  if (!stationUrlAllowed(url)) return { ok: false, error: ADMIN.station };
  if (typeof body.id === "string") {
    const found = state.stations.find((item) => item.id === body.id);
    if (found === undefined) return { ok: false, error: ADMIN.refused };
    found.name = name;
    found.url = url;
    return { ok: true };
  }
  if (state.stations.length >= MAX_ITEMS) return { ok: false, error: ADMIN.refused };
  state.stations.push({ id: id(), name, url });
  return { ok: true };
}

function saveBroadcast(state: AdminState, body: Record<string, unknown>): Applied {
  const morning = clockUpdate(body, "morning", state.morningBroadcast);
  if (!morning.ok) return morning;
  const evening = clockUpdate(body, "evening", state.eveningBroadcast);
  if (!evening.ok) return evening;
  state.morningBroadcast = morning.value;
  state.eveningBroadcast = evening.value;
  return { ok: true };
}

function clockUpdate(
  body: Record<string, unknown>,
  key: string,
  current: string | null,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (!(key in body)) return { ok: true, value: current };
  const value = body[key];
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false, error: ADMIN.refused };
  const decision = broadcastDecision(value);
  if (decision === "quiet") return { ok: false, error: ADMIN.quiet };
  if (decision === "invalid") return { ok: false, error: ADMIN.refused };
  return { ok: true, value };
}

function saveTextList(items: { id: string; text: string }[], body: Record<string, unknown>, id: () => string): Applied {
  const text = textOf(body);
  if (typeof text !== "string") return { ok: false, error: ADMIN.refused };
  if (typeof body.id === "string") {
    const found = items.find((item) => item.id === body.id);
    if (found === undefined) return { ok: false, error: ADMIN.refused };
    found.text = text;
    return { ok: true };
  }
  if (items.length >= MAX_ITEMS) return { ok: false, error: ADMIN.refused };
  items.push({ id: id(), text });
  return { ok: true };
}

function deleteFrom(items: { id: string }[], body: Record<string, unknown>): Applied {
  if (typeof body.id !== "string") return { ok: false, error: ADMIN.refused };
  const index = items.findIndex((item) => item.id === body.id);
  if (index < 0) return { ok: false, error: ADMIN.refused };
  items.splice(index, 1);
  return { ok: true };
}

function textOf(body: Record<string, unknown>): string | null {
  if (typeof body.text !== "string") return null;
  const text = body.text.trim();
  if (text.length === 0 || text.length > MAX_TEXT) return null;
  return text;
}

function cloneState(state: AdminState): AdminState {
  return stateFromJson(JSON.parse(JSON.stringify(state)) as unknown);
}

function textItems(value: unknown): MemoryItem[] {
  if (!Array.isArray(value)) return [];
  const items: MemoryItem[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.text !== "string") continue;
    items.push({ id: entry.id, text: entry.text });
  }
  return items;
}

function reminderItems(value: unknown): ReminderItem[] {
  if (!Array.isArray(value)) return [];
  const items: ReminderItem[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.text !== "string") continue;
    items.push({ id: entry.id, text: entry.text, urgent: entry.urgent === true });
  }
  return items;
}

function stationItems(value: unknown): StationItem[] {
  if (!Array.isArray(value)) return [];
  const items: StationItem[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.name !== "string" || typeof entry.url !== "string") {
      continue;
    }
    items.push({ id: entry.id, name: entry.name, url: entry.url });
  }
  return items;
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function stringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function clockOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return broadcastDecision(value) === "ok" ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
