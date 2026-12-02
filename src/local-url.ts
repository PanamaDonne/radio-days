import { BlockList, isIP } from "node:net";

const LOCAL_NETS = new BlockList();
LOCAL_NETS.addSubnet("127.0.0.0", 8, "ipv4");
LOCAL_NETS.addSubnet("10.0.0.0", 8, "ipv4");
LOCAL_NETS.addSubnet("172.16.0.0", 12, "ipv4");
LOCAL_NETS.addSubnet("192.168.0.0", 16, "ipv4");
LOCAL_NETS.addAddress("::1", "ipv6");
LOCAL_NETS.addSubnet("fc00::", 7, "ipv6");

export function isLocalBindHost(host: string): boolean {
  const trimmed = host.trim();
  if (trimmed.length === 0 || trimmed === "0.0.0.0" || trimmed === "::" || trimmed === "[::]") return false;
  const bracketed = trimmed.includes(":") && !trimmed.startsWith("[") ? `[${trimmed}]` : trimmed;
  return isLocalModelBaseUrl(`http://${bracketed}/`);
}

export function isLocalRadioOrigin(origin: string | undefined): boolean {
  if (origin === undefined) return true;
  const trimmed = origin.trim();
  if (trimmed.length === 0 || trimmed === "null") return false;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  return isLocalBindHost(url.hostname);
}

export function isLocalWebSocketUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") return false;
  if (url.username !== "" || url.password !== "") return false;
  return isLocalBindHost(url.hostname);
}

export function isLocalModelBaseUrl(baseUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(baseUrl.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  return isLocalHost(url.hostname);
}

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

export function normalizeHost(hostname: string): string {
  const bare = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return bare.split("%")[0] ?? "";
}

export function hostNeedsResolution(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (host.length === 0 || isIP(host) !== 0) return false;
  return host === "localhost" || (host.endsWith(".local") && host.length > ".local".length);
}

export function resolvedAddressesAreLocal(addresses: readonly string[]): boolean {
  if (addresses.length === 0) return false;
  return addresses.every((address) => {
    const version = isIP(address);
    if (version === 4) return isIpInLocalNet(address, 4);
    if (version === 6) return isIpInLocalNet(address, 6);
    return false;
  });
}

export function resolvedAddressesAreLoopback(addresses: readonly string[]): boolean {
  if (addresses.length === 0) return false;
  return addresses.every((address) => {
    const version = isIP(address);
    if (version === 4) return LOOPBACK.check(address, "ipv4");
    if (version === 6) return LOOPBACK.check(address, "ipv6");
    return false;
  });
}

function isLocalHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (host.length === 0) return false;
  if (host === "localhost") return true;
  if (host.endsWith(".local") && host.length > ".local".length) return true;
  if (isIP(host) === 4) return isIpInLocalNet(host, 4);
  if (isIP(host) === 6) return isIpInLocalNet(host, 6);
  return false;
}

function isIpInLocalNet(host: string, version: 4 | 6): boolean {
  return LOCAL_NETS.check(host, version === 4 ? "ipv4" : "ipv6");
}
