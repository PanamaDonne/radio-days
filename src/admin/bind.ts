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
