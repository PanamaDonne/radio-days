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

function isLocalHost(hostname: string): boolean {
  const bare = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const host = bare.split("%")[0] ?? "";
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
