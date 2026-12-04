import { randomUUID } from "node:crypto";

import { applyStoredMemory, type MemoryStore } from "../memory/store.ts";
import { EN } from "../messages.ts";
import { scrubError } from "../secrets.ts";
import { stationResolvesPublic } from "../station.ts";
import { adminRequestAllowed, funnelFromEnv, parseAdminHostNames } from "./bind.ts";
import { dataKeyFromEnv, hashPairingKey } from "./crypto.ts";
import { ADMIN } from "./errors.ts";
import { decideSignIn, parseAllowlist } from "./identity.ts";
import { CSRF_TTL_MS, csrfCookie, clearSessionCookie, newToken, readCookie, sessionCookie, SESSION_TTL_MS, tokensMatch, type Session } from "./session.ts";
import { applyAdminAction, publicState, requestsCloudFallback, type AdminState, type PublicState } from "./state.ts";
import { loadAdminState, saveAdminState } from "./store.ts";

export type AdminRuntime = {
  env: NodeJS.ProcessEnv;
  dataDir: string;
  adminPort: number;
  now: () => number;
  whois: (peer: string) => Promise<unknown>;
  serveStatus: () => Promise<unknown>;
  sessions: Map<string, Session>;
  pendingCsrf: Map<string, number>;
  newId: (prefix: string) => string;
  memory?: MemoryStore;
  openMemory?: () => Promise<MemoryStore | null>;
  lookupStation?: (hostname: string) => Promise<readonly string[]>;
};

export type AdminRequest = {
  method: string;
  peerAddress: string;
  headers: Record<string, string | undefined>;
  rawBody: string;
};

export type AdminResponse = {
  status: number;
  cookies: string[];
  body: unknown;
};

export function createAdminRuntime(input: {
  env: NodeJS.ProcessEnv;
  dataDir: string;
  adminPort: number;
  now: () => number;
  whois: (peer: string) => Promise<unknown>;
  serveStatus: () => Promise<unknown>;
  newId?: (prefix: string) => string;
  memory?: MemoryStore;
  openMemory?: () => Promise<MemoryStore | null>;
  lookupStation?: (hostname: string) => Promise<readonly string[]>;
}): AdminRuntime {
  return {
    env: input.env,
    dataDir: input.dataDir,
    adminPort: input.adminPort,
    now: input.now,
    whois: input.whois,
    serveStatus: input.serveStatus,
    sessions: new Map(),
    pendingCsrf: new Map(),
    newId: input.newId ?? ((prefix) => `${prefix}_${randomUUID()}`),
    ...(input.memory === undefined ? {} : { memory: input.memory }),
    ...(input.openMemory === undefined ? {} : { openMemory: input.openMemory }),
    ...(input.lookupStation === undefined ? {} : { lookupStation: input.lookupStation }),
  };
}

export async function handleAdmin(request: AdminRequest, runtime: AdminRuntime): Promise<AdminResponse> {
  try {
    if (
      !adminRequestAllowed(
        header(request, "host"),
        header(request, "origin"),
        parseAdminHostNames(runtime.env.RADIO_DAYS_ADMIN_HOSTS),
      )
    ) {
      return json(403, { error: ADMIN.refused });
    }
    const method = request.method.toUpperCase();
    if (method === "GET") return await readSession(request, runtime);
    if (method === "DELETE") return signOut(request, runtime);
    if (method !== "POST") return json(400, { error: ADMIN.refused });
    const parsed = parseBody(request.rawBody);
    if (!parsed.ok) return json(400, { error: ADMIN.refused });
    if (requestsCloudFallback(parsed.body)) return json(400, { error: ADMIN.cloud });
    if (parsed.body.action === "sign-in") return await signIn(request, runtime, parsed.body);
    return await changeState(request, runtime, parsed.body);
  } catch (error) {
    return json(400, { error: publicError(error, secretValues(request.rawBody, runtime.env)) });
  }
}

async function readSession(request: AdminRequest, runtime: AdminRuntime): Promise<AdminResponse> {
  const session = liveSession(request, runtime);
  if (session === null) return issueCsrf(runtime);
  const state = loadAdminState(runtime.dataDir, dataKeyFromEnv(runtime.env));
  return json(200, signedInBody(session, await visibleState(runtime, state)), []);
}

async function signIn(request: AdminRequest, runtime: AdminRuntime, body: Record<string, unknown>): Promise<AdminResponse> {
  if (body.action !== "sign-in") return json(400, { error: ADMIN.refused });
  if (!pendingCsrfOk(request, runtime)) return json(403, { error: ADMIN.refused });
  const decision = await decideSignIn({
    peerAddress: request.peerAddress,
    allowlist: parseAllowlist(runtime.env.RADIO_DAYS_ADMIN_ALLOWLIST),
    headerLogin: header(request, "tailscale-user-login"),
    funnelRequest: header(request, "tailscale-funnel-request"),
    funnelConfig: funnelFromEnv(runtime.env),
    adminPort: runtime.adminPort,
    whois: (peer) => runtime.whois(peer),
    serveStatus: () => runtime.serveStatus(),
  });
  if (!decision.ok) return json(403, { error: ADMIN.signIn });
  const state = await visibleState(runtime, loadAdminState(runtime.dataDir, dataKeyFromEnv(runtime.env)));
  const token = csrfToken(request);
  if (token !== null) runtime.pendingCsrf.delete(token);
  const session = createSession(runtime, decision.login);
  return json(200, signedInBody(session, state), [sessionCookie(session.id)]);
}

async function changeState(request: AdminRequest, runtime: AdminRuntime, body: Record<string, unknown>): Promise<AdminResponse> {
  const session = requireSession(request, runtime);
  if (!session.ok) return session.response;
  const key = dataKeyFromEnv(runtime.env);
  const current = loadAdminState(runtime.dataDir, key);
  const memory = await activeMemory(runtime);
  if (memory !== undefined && isMemoryAction(body.action)) {
    const applied = await applyStoredMemory(memory, body);
    if (!applied.ok) return json(400, { error: applied.error });
    return json(200, signedInBody(session.session, await overlayMemory(current, memory)));
  }
  if (body.action === "save-station") {
    const url = typeof body.url === "string" ? body.url : "";
    if (!(await stationResolvesPublic(url, runtime.lookupStation))) return json(400, { error: ADMIN.station });
  }
  const applied = applyAdminAction(current, body, runtime.newId, hashPairingKey);
  if (!applied.ok) return json(400, { error: applied.error });
  saveAdminState(runtime.dataDir, key, applied.state);
  const view = memory === undefined ? applied.state : await overlayMemory(applied.state, memory);
  return json(200, signedInBody(session.session, view));
}

function signOut(request: AdminRequest, runtime: AdminRuntime): AdminResponse {
  const session = requireSession(request, runtime);
  if (!session.ok) return session.response;
  runtime.sessions.delete(session.session.id);
  const issued = issueCsrf(runtime);
  return { status: 200, cookies: [clearSessionCookie(), ...issued.cookies], body: issued.body };
}

function requireSession(
  request: AdminRequest,
  runtime: AdminRuntime,
): { ok: true; session: Session } | { ok: false; response: AdminResponse } {
  const session = liveSession(request, runtime);
  if (session === null) return { ok: false, response: json(401, { error: ADMIN.session }) };
  const sent = header(request, "x-csrf-token");
  if (sent === undefined || !tokensMatch(sent, session.csrf)) return { ok: false, response: json(403, { error: ADMIN.refused }) };
  return { ok: true, session };
}

function liveSession(request: AdminRequest, runtime: AdminRuntime): Session | null {
  const id = readCookie(header(request, "cookie"), "radio_days_session");
  if (id === null) return null;
  const session = runtime.sessions.get(id);
  if (session === undefined) return null;
  if (runtime.now() >= session.expiresAt) {
    runtime.sessions.delete(id);
    return null;
  }
  return session;
}

function issueCsrf(runtime: AdminRuntime): AdminResponse {
  const now = runtime.now();
  const token = newToken();
  runtime.pendingCsrf.set(token, now + CSRF_TTL_MS);
  return json(200, { signedIn: false, csrf: token }, [csrfCookie(token)]);
}

function pendingCsrfOk(request: AdminRequest, runtime: AdminRuntime): boolean {
  const headerToken = header(request, "x-csrf-token");
  const cookieToken = readCookie(header(request, "cookie"), "radio_days_csrf");
  if (headerToken === undefined || cookieToken === null || !tokensMatch(headerToken, cookieToken)) return false;
  const expires = runtime.pendingCsrf.get(cookieToken);
  if (expires === undefined || runtime.now() >= expires) return false;
  return true;
}

function csrfToken(request: AdminRequest): string | null {
  return readCookie(header(request, "cookie"), "radio_days_csrf");
}

function createSession(runtime: AdminRuntime, login: string): Session {
  const session = {
    id: newToken(),
    login,
    csrf: newToken(),
    expiresAt: runtime.now() + SESSION_TTL_MS,
  };
  runtime.sessions.set(session.id, session);
  return session;
}

function signedInBody(session: Session, state: AdminState): { signedIn: true; login: string; csrf: string } & PublicState {
  return { signedIn: true, login: session.login, csrf: session.csrf, ...publicState(state) };
}

function parseBody(raw: string): { ok: true; body: Record<string, unknown> } | { ok: false } {
  if (raw.length > 65_536) return { ok: false };
  let parsed: unknown;
  try {
    parsed = raw.length === 0 ? {} : (JSON.parse(raw) as unknown);
  } catch {
    return { ok: false };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false };
  const body: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) body[key] = value;
  return { ok: true, body };
}

function header(request: AdminRequest, name: string): string | undefined {
  return request.headers[name];
}

function json(status: number, body: unknown, cookies: string[] = []): AdminResponse {
  return { status, cookies, body };
}

async function activeMemory(runtime: AdminRuntime): Promise<MemoryStore | undefined> {
  if (runtime.memory !== undefined) return runtime.memory;
  if (runtime.openMemory === undefined) return undefined;
  const opened = await runtime.openMemory();
  return opened ?? undefined;
}

async function visibleState(runtime: AdminRuntime, state: AdminState): Promise<AdminState> {
  const memory = await activeMemory(runtime);
  if (memory === undefined) return state;
  return overlayMemory(state, memory);
}

async function overlayMemory(state: AdminState, memory: MemoryStore): Promise<AdminState> {
  const items = await memory.list();
  return {
    ...state,
    memories: items.filter((item) => item.kind === "memory").map((item) => ({ id: item.id, text: item.text })),
    habits: items.filter((item) => item.kind === "habit").map((item) => ({ id: item.id, text: item.text })),
  };
}

function isMemoryAction(action: unknown): boolean {
  return action === "save-memory" || action === "delete-memory" || action === "save-habit" || action === "delete-habit";
}

function publicError(error: unknown, secrets: readonly string[]): string {
  const known = error instanceof Error ? error.message : "";
  const safe =
    known === ADMIN.dataKey ||
    known === ADMIN.unreadable ||
    known === EN.memoryRemote ||
    known === EN.memoryFailed ||
    known === "Refusing to follow a symlink" ||
    known === "Refusing to write outside the directory"
      ? known
      : ADMIN.refused;
  return scrubError(error, secrets, safe).message;
}

function secretValues(rawBody: string, env: NodeJS.ProcessEnv): string[] {
  const secrets: string[] = [];
  const dataKey = env.RADIO_DAYS_ADMIN_DATA_KEY;
  if (dataKey !== undefined && dataKey.length > 0) secrets.push(dataKey);
  if (rawBody.length > 0) secrets.push(rawBody);
  try {
    collectStrings(JSON.parse(rawBody) as unknown, secrets);
  } catch {
    return secrets;
  }
  return secrets;
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (value.length > 0) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectStrings(entry, out);
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) collectStrings(entry, out);
  }
}
