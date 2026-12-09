import { isHouseAddress } from "../local-url.ts";
import { ADMIN } from "./errors.ts";

export type AdminState = {
  pairingKeyHash: string | null;
  wifiSsid: string;
  wifiPassword: string;
};

export type PublicState = {
  wifi: { ssid: string; passwordSet: boolean } | null;
  pairingKeySet: boolean;
};

export function emptyState(): AdminState {
  return {
    pairingKeyHash: null,
    wifiSsid: "",
    wifiPassword: "",
  };
}

export function publicState(state: AdminState): PublicState {
  return {
    wifi: state.wifiSsid.length > 0 ? { ssid: state.wifiSsid, passwordSet: state.wifiPassword.length > 0 } : null,
    pairingKeySet: state.pairingKeyHash !== null,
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
  hashPairingKey: (pairingKey: string) => string,
): { ok: true; state: AdminState } | { ok: false; error: string } {
  const action = body.action;
  if (typeof action !== "string") return { ok: false, error: ADMIN.refused };
  const next = cloneState(state);
  const applied = applyTo(next, action, body, hashPairingKey);
  if (!applied.ok) return applied;
  return { ok: true, state: next };
}

function applyTo(
  state: AdminState,
  action: string,
  body: Record<string, unknown>,
  hashPairingKey: (pairingKey: string) => string,
): Applied {
  switch (action) {
    case "save-wifi":
      return saveWifi(state, body);
    case "save-pairing":
      return savePairing(state, body, hashPairingKey);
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

function cloneState(state: AdminState): AdminState {
  return stateFromJson(JSON.parse(JSON.stringify(state)) as unknown);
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
