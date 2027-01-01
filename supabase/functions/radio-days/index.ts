import {
  createSupabaseDevices,
  createSupabaseRateLimit,
  createSupabaseStore,
  ERRORS,
  handleRadioRequest,
  readStoreConfig,
  timedFetch,
  type EnvReader,
} from "./handler.ts";

declare const Deno: {
  serve: (handler: (request: Request) => Response | Promise<Response>) => void;
  env: { get: (name: string) => string | undefined };
};

const env: EnvReader = (name) => Deno.env.get(name);

Deno.serve((request) => {
  const config = readStoreConfig(env);
  if (config === null) {
    return new Response(JSON.stringify({ error: ERRORS.notConfigured }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }
  const fetchImpl = timedFetch(fetch);
  return handleRadioRequest(request, {
    env,
    fetchImpl,
    store: createSupabaseStore({ ...config, fetchImpl }),
    devices: createSupabaseDevices({ ...config, fetchImpl }),
    rateLimit: createSupabaseRateLimit({ ...config, fetchImpl }),
  });
});
