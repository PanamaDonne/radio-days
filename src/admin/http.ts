import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { parse, type UrlWithParsedQuery } from "node:url";

import { memoryLoader } from "../memory/open.ts";
import { adminBindAllowed } from "./bind.ts";
import { ADMIN } from "./errors.ts";
import { createAdminRuntime, handleAdmin, type AdminRequest, type AdminResponse, type AdminRuntime } from "./handle.ts";
import { tailscaleServeStatus, tailscaleWhois } from "./tailscale.ts";

export type NextHandle = (req: IncomingMessage, res: ServerResponse, parsedUrl?: UrlWithParsedQuery) => Promise<void> | void;

let productionRuntime: AdminRuntime | null = null;

export function setAdminRuntime(runtime: AdminRuntime | null): void {
  productionRuntime = runtime;
}

export function getAdminRuntime(): AdminRuntime {
  if (productionRuntime === null) {
    productionRuntime = createProductionRuntime(process.env, readAdminPort(process.env.RADIO_DAYS_ADMIN_PORT));
  }
  return productionRuntime;
}

export function createProductionRuntime(env: NodeJS.ProcessEnv, adminPort: number): AdminRuntime {
  return createAdminRuntime({
    env,
    dataDir: resolve("data"),
    adminPort,
    now: () => Date.now(),
    whois: (peer) => tailscaleWhois(peer, env),
    serveStatus: () => tailscaleServeStatus(env),
    openMemory: memoryLoader(env),
  });
}

export function readAdminPort(value: string | undefined): number {
  if (value === undefined || value.trim().length === 0) return 3000;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65_535) throw new Error(ADMIN.bind);
  return parsed;
}

export function createAdminAppServer(runtime: AdminRuntime, nextHandle: NextHandle): Server {
  return createServer((req, res) => {
    void dispatch(req, res, runtime, nextHandle).catch(() => {
      if (!res.headersSent) send(res, { status: 400, cookies: [], body: { error: ADMIN.refused } });
    });
  });
}

async function dispatch(req: IncomingMessage, res: ServerResponse, runtime: AdminRuntime, nextHandle: NextHandle): Promise<void> {
  if (await routeAdmin(req, res, runtime)) return;
  const peer = req.socket.remoteAddress ?? "";
  delete req.headers["x-radio-days-peer"];
  req.headers["x-radio-days-peer"] = peer;
  const parsed = parse(req.url ?? "/", true);
  await nextHandle(req, res, parsed);
}

export async function routeAdmin(req: IncomingMessage, res: ServerResponse, runtime: AdminRuntime): Promise<boolean> {
  const url = parse(req.url ?? "/", false);
  if (url.pathname !== "/api/admin") return false;
  await onAdminRequest(req, res, runtime);
  return true;
}

export async function onAdminRequest(req: IncomingMessage, res: ServerResponse, runtime: AdminRuntime): Promise<void> {
  const peer = req.socket.remoteAddress ?? "";
  const request = await adminRequestFromNode(req, peer);
  const response = await handleAdmin(request, runtime);
  send(res, response);
}

export async function handleGet(request: Request): Promise<Response> {
  return fromWeb(request);
}

export async function handlePost(request: Request): Promise<Response> {
  return fromWeb(request);
}

export async function handleDelete(request: Request): Promise<Response> {
  return fromWeb(request);
}

async function fromWeb(request: Request): Promise<Response> {
  const headers: Record<string, string | undefined> = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  if (headers.host === undefined) {
    try {
      headers.host = new URL(request.url).host;
    } catch {
      headers.host = "";
    }
  }
  const response = await handleAdmin(
    {
      method: request.method,
      peerAddress: request.headers.get("x-radio-days-peer") ?? "",
      headers,
      rawBody: request.method.toUpperCase() === "GET" ? "" : await request.text(),
    },
    getAdminRuntime(),
  );
  return toWeb(response);
}

export function listenAdmin(server: Server, host: string, port: number, funnel: boolean): Promise<number> {
  if (!adminBindAllowed(host, funnel)) return Promise.reject(new Error(ADMIN.bind));
  return new Promise((resolve, reject) => {
    const fail = (): void => reject(new Error(ADMIN.bind));
    server.once("error", fail);
    server.listen(port, host, () => {
      server.off("error", fail);
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error(ADMIN.bind));
        return;
      }
      resolve(address.port);
    });
  });
}

async function adminRequestFromNode(req: IncomingMessage, peerAddress: string): Promise<AdminRequest> {
  const headers: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (key.toLowerCase() === "x-radio-days-peer") continue;
    if (typeof value === "string") headers[key.toLowerCase()] = value;
    else if (Array.isArray(value)) headers[key.toLowerCase()] = value[0];
  }
  return {
    method: req.method ?? "GET",
    peerAddress,
    headers,
    rawBody: await readBody(req),
  };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > 65_536) {
        reject(new Error(ADMIN.refused));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => reject(new Error(ADMIN.refused)));
  });
}

function send(res: ServerResponse, response: AdminResponse): void {
  const headers: Record<string, string | string[]> = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  if (response.cookies.length > 0) headers["set-cookie"] = response.cookies;
  res.writeHead(response.status, headers);
  res.end(JSON.stringify(response.body));
}

function toWeb(response: AdminResponse): Response {
  const headers = new Headers();
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  for (const cookie of response.cookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(response.body), { status: response.status, headers });
}
