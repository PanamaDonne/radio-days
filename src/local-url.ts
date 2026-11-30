import { BlockList, isIP } from "node:net";

const LOCAL_NETS = new BlockList();
LOCAL_NETS.addSubnet("127.0.0.0", 8, "ipv4");
LOCAL_NETS.addSubnet("10.0.0.0", 8, "ipv4");
LOCAL_NETS.addSubnet("172.16.0.0", 12, "ipv4");
LOCAL_NETS.addSubnet("192.168.0.0", 16, "ipv4");
LOCAL_NETS.addSubnet("169.254.0.0", 16, "ipv4");
LOCAL_NETS.addAddress("::1", "ipv6");
LOCAL_NETS.addSubnet("fc00::", 7, "ipv6");
LOCAL_NETS.addSubnet("fe80::", 10, "ipv6");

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
  const mapped = ipv4FromMapped(host);
  if (mapped !== null) return isIpInLocalNet(mapped, 4);
  if (isIP(host) === 4) return isIpInLocalNet(host, 4);
  if (isIP(host) === 6) return isIpInLocalNet(host, 6);
  return false;
}

function isIpInLocalNet(host: string, version: 4 | 6): boolean {
  return LOCAL_NETS.check(host, version === 4 ? "ipv4" : "ipv6");
}

function ipv4FromMapped(host: string): string | null {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(host);
  if (dotted?.[1] !== undefined) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  const high = hex?.[1];
  const low = hex?.[2];
  if (high === undefined || low === undefined) return null;
  const hi = Number.parseInt(high, 16);
  const lo = Number.parseInt(low, 16);
  if (!Number.isInteger(hi) || !Number.isInteger(lo)) return null;
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}
