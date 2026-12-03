import { BlockList, isIP } from "node:net";

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

const TAILSCALE_V4 = new BlockList();
TAILSCALE_V4.addSubnet("100.64.0.0", 10, "ipv4");

const TAILSCALE_V6 = new BlockList();
TAILSCALE_V6.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");

export type PeerKind = "loopback" | "tailscale" | "other";

export function unwrapPeer(address: string): string {
  const trimmed = address.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const host = trimmed.split("%")[0] ?? "";
  if (host.startsWith("::ffff:")) {
    const mapped = host.slice("::ffff:".length);
    if (isIP(mapped) === 4) return mapped;
  }
  return host;
}

export function classifyPeer(address: string): PeerKind {
  const host = unwrapPeer(address);
  if (host === "localhost") return "loopback";
  const version = isIP(host);
  if (version === 4) {
    if (LOOPBACK.check(host, "ipv4")) return "loopback";
    if (TAILSCALE_V4.check(host, "ipv4")) return "tailscale";
    return "other";
  }
  if (version === 6) {
    if (LOOPBACK.check(host, "ipv6")) return "loopback";
    if (TAILSCALE_V6.check(host, "ipv6")) return "tailscale";
    return "other";
  }
  return "other";
}

export function funnelFromEnv(env: NodeJS.ProcessEnv): boolean {
  const value = env.RADIO_DAYS_ADMIN_FUNNEL?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

export function adminBindAllowed(host: string, funnel: boolean): boolean {
  if (funnel) return false;
  const bare = unwrapPeer(host);
  if (bare.length === 0 || bare === "0.0.0.0" || bare === "::") return false;
  if (bare === "localhost") return true;
  const kind = classifyPeer(bare);
  return kind === "loopback" || kind === "tailscale";
}

export function parseAdminHostNames(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const name = part.trim().toLowerCase().replace(/\.$/, "");
    if (!isAdminHostName(name)) continue;
    out.push(name);
  }
  return out;
}

export function adminRequestAllowed(
  hostHeader: string | undefined,
  originHeader: string | undefined,
  allowedNames: readonly string[],
): boolean {
  const host = headerHost(hostHeader);
  if (host === null || !adminHostOk(host, allowedNames)) return false;
  if (originHeader === undefined || originHeader.trim().length === 0) return true;
  return originHost(originHeader) === host;
}

function adminHostOk(host: string, allowedNames: readonly string[]): boolean {
  if (host === "localhost") return true;
  const kind = classifyPeer(host);
  if (kind === "loopback" || kind === "tailscale") return true;
  return allowedNames.includes(host);
}

function isAdminHostName(name: string): boolean {
  if (name.length === 0 || name.length > 253 || name.startsWith(".") || name.endsWith(".")) return false;
  if (name.includes("..") || name.includes("/") || name.includes("@") || name.includes("\\") || name.includes(" ")) return false;
  if (isIP(unwrapPeer(name)) !== 0) return false;
  return /^[a-z0-9.-]+$/.test(name);
}

function headerHost(value: string | undefined): string | null {
  if (value === undefined) return null;
  const first = value.split(",")[0]?.trim().toLowerCase() ?? "";
  if (first.length === 0 || first.includes("/")) return null;
  return splitHost(first);
}

function originHost(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username.length > 0 || url.password.length > 0) return null;
  return url.hostname.toLowerCase().replace(/\.$/, "");
}

function splitHost(value: string): string | null {
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    if (end <= 1) return null;
    return value.slice(1, end);
  }
  const colon = value.lastIndexOf(":");
  if (colon > 0 && /^\d+$/.test(value.slice(colon + 1))) return value.slice(0, colon);
  return value;
}
