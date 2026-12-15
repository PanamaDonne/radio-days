import type { StationLookup } from "../station.ts";
import { secretValues } from "../worker-env.ts";
import type { SearchSession } from "../web-search.ts";
import { EN } from "../messages.ts";
import type { MusicLog } from "./log.ts";
import { plainText, textContainsSecret } from "./plain-text.ts";
import { playStoredStation, type StoredStationPlay } from "./stations.ts";
import type { TasteProfile } from "./taste.ts";

const FILLER = /^(?:something|some|a|an|the|me|please|bit|of|little|just)$/i;
const MAX_HINT_WORDS = 4;

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export type TasteStationPick = StoredStationPlay;

// A request that names nothing is chosen from a stored taste name. A named station,
// a hint that matches no stored name, and an empty profile stay on the ordinary search.
export async function pickTasteStation(input: {
  utterance: string;
  request?: { hint: string | null };
  profile: TasteProfile;
  log: MusicLog | null;
  session: SearchSession;
  fetchImpl: FetchImpl;
  lookupHost?: StationLookup;
  protectedText: readonly string[];
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}): Promise<TasteStationPick> {
  const request = input.request ?? unnamedRadioRequest(input.utterance);
  if (request === null) return { ok: false, fallThrough: true };
  const secrets = [...secretValues(input.env), ...input.protectedText];
  if (request.hint !== null && textContainsSecret(request.hint, secrets)) return { ok: false, fallThrough: false, text: EN.failed };
  return playStoredStation({
    profile: input.profile,
    session: input.session,
    log: input.log,
    secrets,
    fetchImpl: input.fetchImpl,
    lookupHost: input.lookupHost,
    hint: request.hint,
    signal: input.signal,
  });
}

export function unnamedRadioRequest(utterance: string): { hint: string | null } | null {
  const text = plainText(utterance).replace(/[.!?]+$/g, "").trim();
  const play = /^(?:please\s+)?(?:turn on|play|put on|start)\s+(.+)$/i.exec(text);
  if (play === null) return null;
  const rest = play[1] ?? "";
  const onThe = /^(.*?)(?:\s+on\s+the\s+(?:radio|station))$/i.exec(rest);
  if (onThe !== null) return hintFrom(onThe[1] ?? "");
  const tail = /^(.*?)(?:\s+(?:radio|station))$/i.exec(rest);
  if (tail !== null) return hintFrom(tail[1] ?? "");
  if (/^(?:the\s+|some\s+)?(?:radio|station)$/i.test(rest)) return { hint: null };
  return null;
}

function hintFrom(raw: string): { hint: string | null } | null {
  const kept = plainText(raw)
    .split(" ")
    .filter((word) => word.length > 0 && !FILLER.test(word));
  if (kept.length === 0) return { hint: null };
  if (kept.length > MAX_HINT_WORDS) return null;
  if (!kept.every((word) => /^[\p{L}\p{N}][\p{L}\p{N}'’.-]*$/u.test(word))) return null;
  return { hint: kept.join(" ") };
}
