import type { StationLookup } from "../station.ts";
import { secretValues } from "../worker-env.ts";
import type { SearchSession } from "../web-search.ts";
import { EN } from "../messages.ts";
import type { MusicLog } from "./log.ts";
import { textContainsSecret } from "./plain-text.ts";
import { playStoredStation, type StoredStationPlay } from "./stations.ts";
import type { TasteProfile } from "./taste.ts";

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export type TasteStationPick = StoredStationPlay;

// A request that names nothing is chosen from a stored taste name. A named station,
// a hint that matches no stored name, and an empty profile stay on the ordinary search.
export async function pickTasteStation(input: {
  request: { hint: string | null };
  profile: TasteProfile;
  log: MusicLog | null;
  session: SearchSession;
  fetchImpl: FetchImpl;
  lookupHost?: StationLookup;
  protectedText: readonly string[];
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}): Promise<TasteStationPick> {
  const secrets = [...secretValues(input.env), ...input.protectedText];
  if (input.request.hint !== null && textContainsSecret(input.request.hint, secrets)) {
    return { ok: false, fallThrough: false, text: EN.failed };
  }
  return playStoredStation({
    profile: input.profile,
    session: input.session,
    log: input.log,
    secrets,
    fetchImpl: input.fetchImpl,
    lookupHost: input.lookupHost,
    hint: input.request.hint,
    signal: input.signal,
  });
}
