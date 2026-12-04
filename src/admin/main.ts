import { createRequire } from "node:module";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL, type UrlWithParsedQuery } from "node:url";

import { configuredEnv } from "../env.ts";
import { funnelFromEnv } from "./bind.ts";
import { ADMIN } from "./errors.ts";
import { createAdminAppServer, createProductionRuntime, listenAdmin, readAdminPort, setAdminRuntime } from "./http.ts";

const require = createRequire(import.meta.url);

type NextHandler = (req: IncomingMessage, res: ServerResponse, parsedUrl?: UrlWithParsedQuery) => Promise<void>;

type NextApp = {
  prepare(): Promise<void>;
  getRequestHandler(): NextHandler;
};

function loadNext(options: { dev: boolean; dir: string; hostname: string; port: number }): NextApp {
  const loaded: unknown = require("next");
  const factory = nextFactory(loaded);
  if (factory === null) throw new Error(ADMIN.refused);
  return factory(options);
}

function nextFactory(loaded: unknown): ((options: { dev: boolean; dir: string; hostname: string; port: number }) => NextApp) | null {
  if (typeof loaded === "function") return loaded as (options: { dev: boolean; dir: string; hostname: string; port: number }) => NextApp;
  if (typeof loaded === "object" && loaded !== null && "default" in loaded && typeof loaded.default === "function") {
    return loaded.default as (options: { dev: boolean; dir: string; hostname: string; port: number }) => NextApp;
  }
  return null;
}

async function main(): Promise<void> {
  const host = configuredEnv(process.env, "RADIO_DAYS_ADMIN_HOST") ?? "127.0.0.1";
  const funnel = funnelFromEnv(process.env);
  let port: number;
  try {
    port = readAdminPort(process.env.RADIO_DAYS_ADMIN_PORT);
  } catch {
    process.stderr.write(`${ADMIN.bind}\n`);
    process.exitCode = 1;
    return;
  }
  const runtime = createProductionRuntime(process.env, port);
  setAdminRuntime(runtime);
  const app = loadNext({
    dev: process.env.NODE_ENV !== "production",
    dir: resolve("admin"),
    hostname: host,
    port,
  });
  const handle = app.getRequestHandler();
  await app.prepare();
  const server = createAdminAppServer(runtime, (req, res, parsed) => handle(req, res, parsed));
  try {
    const listening = await listenAdmin(server, host, port, funnel);
    const shown = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    process.stderr.write(`Web admin listening on http://${shown}:${listening}\n`);
  } catch {
    process.stderr.write(`${ADMIN.bind}\n`);
    process.exitCode = 1;
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isDirectRun()) {
  main().catch(() => {
    process.stderr.write(`${ADMIN.refused}\n`);
    process.exitCode = 1;
  });
}
