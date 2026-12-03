import { classifyPeer, type PeerKind } from "./bind.ts";

export function parseAllowlist(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const entry = part.trim().toLowerCase();
    if (!isUserLogin(entry)) continue;
    out.push(entry);
  }
  return out;
}

export function loginAllowed(allowlist: readonly string[], login: string | null): boolean {
  if (login === null) return false;
  const entry = login.trim().toLowerCase();
  if (!isUserLogin(entry)) return false;
  return allowlist.includes(entry);
}

function isUserLogin(entry: string): boolean {
  if (entry.length === 0 || !entry.includes("@") || entry.includes("tag:")) return false;
  for (let index = 0; index < entry.length; index += 1) {
    const code = entry.charCodeAt(index);
    if (code <= 31 || code === 127) return false;
  }
  return true;
}

export function loginFromWhois(payload: unknown): { login: string | null; tagged: boolean } {
  if (!isRecord(payload)) return { login: null, tagged: false };
  const node = payload.Node ?? payload.node;
  const user = payload.UserProfile ?? payload.userProfile;
  return { login: loginField(user), tagged: tagsOf(node).length > 0 };
}

function loginField(user: unknown): string | null {
  if (!isRecord(user)) return null;
  const login = user.LoginName ?? user.loginName;
  return typeof login === "string" ? login : null;
}

function tagsOf(node: unknown): string[] {
  if (!isRecord(node)) return [];
  const tags = node.Tags ?? node.tags;
  if (!Array.isArray(tags)) return [];
  return tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0);
}

export function serveProxiesAdmin(status: unknown, port: number): { proxied: boolean; funnel: boolean } {
  let proxied = false;
  let funnel = false;
  for (const config of serveConfigs(status)) {
    const web = config.Web ?? config.web;
    if (!isRecord(web)) continue;
    for (const [webKey, entry] of Object.entries(web)) {
      for (const handler of handlersOf(entry)) {
        const proxy = proxyOf(handler);
        if (proxy === null || !loopbackProxy(proxy, port)) continue;
        proxied = true;
        if (routeFunnel(config, webKey, entry, handler)) funnel = true;
      }
    }
  }
  return { proxied, funnel };
}

export async function decideSignIn(input: {
  peerAddress: string;
  allowlist: readonly string[];
  headerLogin: string | undefined;
  funnelRequest: string | undefined;
  funnelConfig: boolean;
  adminPort: number;
  whois: (peer: string) => Promise<unknown>;
  serveStatus: () => Promise<unknown>;
}): Promise<{ ok: true; login: string } | { ok: false }> {
  if (input.funnelConfig || input.funnelRequest !== undefined) return { ok: false };
  const kind: PeerKind = classifyPeer(input.peerAddress);
  if (kind === "other") return { ok: false };
  if (kind === "tailscale") return tailnetLogin(input);
  return serveLogin(input);
}

async function tailnetLogin(input: {
  peerAddress: string;
  allowlist: readonly string[];
  whois: (peer: string) => Promise<unknown>;
}): Promise<{ ok: true; login: string } | { ok: false }> {
  let payload: unknown;
  try {
    payload = await input.whois(input.peerAddress);
  } catch {
    return { ok: false };
  }
  const parsed = loginFromWhois(payload);
  if (parsed.tagged || parsed.login === null || !loginAllowed(input.allowlist, parsed.login)) return { ok: false };
  return { ok: true, login: parsed.login.trim() };
}

async function serveLogin(input: {
  allowlist: readonly string[];
  headerLogin: string | undefined;
  adminPort: number;
  serveStatus: () => Promise<unknown>;
}): Promise<{ ok: true; login: string } | { ok: false }> {
  let status: unknown;
  try {
    status = await input.serveStatus();
  } catch {
    return { ok: false };
  }
  const route = serveProxiesAdmin(status, input.adminPort);
  if (!route.proxied || route.funnel) return { ok: false };
  const header = input.headerLogin;
  if (header === undefined || !loginAllowed(input.allowlist, header)) return { ok: false };
  return { ok: true, login: header.trim() };
}

function serveConfigs(status: unknown): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number): void => {
    if (!isRecord(value) || depth > 8 || seen.has(value)) return;
    seen.add(value);
    if (isRecord(value.Web) || isRecord(value.web)) found.push(value);
    const foreground = value.Foreground ?? value.foreground;
    if (!isRecord(foreground)) return;
    if (isRecord(foreground.Web) || isRecord(foreground.web)) found.push(foreground);
    for (const child of Object.values(foreground)) visit(child, depth + 1);
  };
  visit(status, 0);
  if (isRecord(status)) {
    for (const key of ["ServeConfig", "serveConfig", "Config", "config"]) visit(status[key], 0);
  }
  return found;
}

function handlersOf(entry: unknown): unknown[] {
  if (!isRecord(entry)) return [];
  const handlers = entry.Handlers ?? entry.handlers;
  if (Array.isArray(handlers)) return handlers;
  if (isRecord(handlers)) return Object.values(handlers);
  return [];
}

function proxyOf(handler: unknown): string | null {
  if (!isRecord(handler)) return null;
  const proxy = handler.Proxy ?? handler.proxy;
  return typeof proxy === "string" ? proxy : null;
}

function loopbackProxy(proxy: string, port: number): boolean {
  let url: URL;
  try {
    url = new URL(proxy);
  } catch {
    return false;
  }
  if (url.protocol !== "http:") return false;
  if (url.username.length > 0 || url.password.length > 0) return false;
  const host = url.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") return false;
  const parsed = url.port.length === 0 ? 80 : Number(url.port);
  return parsed === port;
}

function routeFunnel(config: Record<string, unknown>, webKey: string, entry: unknown, handler: unknown): boolean {
  if (config.Funnel === true || config.funnel === true) return true;
  const allow = config.AllowFunnel ?? config.allowFunnel;
  if (allow === true) return true;
  if (isRecord(allow) && allow[webKey] === true) return true;
  if (isRecord(entry) && (entry.Funnel === true || entry.funnel === true)) return true;
  if (isRecord(handler) && (handler.Funnel === true || handler.funnel === true)) return true;
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
