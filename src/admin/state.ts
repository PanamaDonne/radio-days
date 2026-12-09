import { isHouseAddress } from "../local-url.ts";
import { ADMIN } from "./errors.ts";

export type MemoryItem = { id: string; text: string };

export type AdminState = {
  pairingKeyHash: string | null;
  wifiSsid: string;
  wifiPassword: string;
  memories: MemoryItem[];
};

export type PublicState = {
  wifi: { ssid: string; passwordSet: boolean } | null;
  pairingKeySet: boolean;
  memories: MemoryItem[];
};

const MAX_TEXT = 2_000;
const MAX_ITEMS = 100;

export function emptyState(): AdminState {
  return {
    pairingKeyHash: null,
    wifiSsid: "",
    wifiPassword: "",
    memories: [],
  };
}

export function publicState(state: AdminState): PublicState {
  return {
    wifi: state.wifiSsid.length > 0 ? { ssid: state.wifiSsid, passwordSet: state.wifiPassword.length > 0 } : null,
    pairingKeySet: state.pairingKeyHash !== null,
    memories: state.memories.map((item) => ({ id: item.id, text: item.text })),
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
    case "save-memory":
      return saveTextList(state.memories, body, () => ids("mem"));
    case "delete-memory":
      return deleteFrom(state.memories, body);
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
    memories: textItems(value.memories),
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

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function stringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
