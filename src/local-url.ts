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

const LINK_LOCAL = new BlockList();
LINK_LOCAL.addSubnet("169.254.0.0", 16, "ipv4");
LINK_LOCAL.addSubnet("fe80::", 10, "ipv6");

const UNSPECIFIED = new BlockList();
UNSPECIFIED.addAddress("0.0.0.0", "ipv4");
UNSPECIFIED.addAddress("::", "ipv6");

export function isHouseAddress(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (isLocalHost(host)) return true;
  const version = isIP(host);
  if (version === 4) return LINK_LOCAL.check(host, "ipv4") || UNSPECIFIED.check(host, "ipv4");
  if (version === 6) {
    if (LINK_LOCAL.check(host, "ipv6") || UNSPECIFIED.check(host, "ipv6")) return true;
    const embedded = compatibleV4(host);
    return embedded !== null && isHouseAddress(embedded);
  }
  return false;
}

function compatibleV4(host: string): string | null {
  const dotted = /^::(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host);
  if (dotted?.[1] !== undefined && isIP(dotted[1]) === 4) return dotted[1];
  const hex = /^::(?!ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (hex?.[1] === undefined || hex[2] === undefined) return null;
  const high = Number.parseInt(hex[1], 16);
  const low = Number.parseInt(hex[2], 16);
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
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
