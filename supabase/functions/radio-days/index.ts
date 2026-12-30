import {
  createSupabaseStore,
  handleRadioRequest,
  type EnvReader,
} from "./handler.ts";

declare const Deno: {
  serve: (handler: (request: Request) => Response | Promise<Response>) => void;
  env: { get: (name: string) => string | undefined };
};

const env: EnvReader = (name) => Deno.env.get(name);

function storeFromEnv() {
  const url = env("SUPABASE_URL")?.trim() ?? "";
  const serviceKey =
    env("SUPABASE_SERVICE_ROLE_KEY")?.trim() ||
    env("SUPABASE_SECRET_KEY")?.trim() ||
    "";
  if (url.length === 0 || serviceKey.length === 0) {
    throw new Error("store");
  }
  return createSupabaseStore({ url, serviceKey, fetchImpl: fetch });
}

Deno.serve((request) =>
  handleRadioRequest(request, {
    env,
    fetchImpl: fetch,
    store: storeFromEnv(),
  }),
);
