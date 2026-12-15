import type { RadioConfig } from "./config.ts";
import { EN } from "./messages.ts";
import { isHostileText, isInstructionText } from "./music/plain-text.ts";
import { completeChat } from "./provider.ts";

export const HEARD_ACTIONS = [
  "album",
  "track",
  "podcast",
  "station",
  "search",
  "hold",
  "stop",
  "volume",
  "chat",
  "refuse",
] as const;

export type HeardAction = (typeof HEARD_ACTIONS)[number];

export const HEARD_WHEN = ["", "latest", "best", "any", "song"] as const;
export type HeardWhen = (typeof HEARD_WHEN)[number];

export type Heard = {
  action: HeardAction;
  title: string;
  artist: string;
  show: string;
  name: string;
  query: string;
  when: HeardWhen;
  decade: string;
  year: string;
  direction: "" | "down" | "up";
  contest: string;
  edition: string;
};

const HEARD_KEYS = [
  "action",
  "title",
  "artist",
  "show",
  "name",
  "query",
  "when",
  "decade",
  "year",
  "direction",
  "contest",
  "edition",
] as const;

const FIELD_LIMIT = 200;

export const HEARD_PROMPT = [
  "You interpret one spoken request for a home radio.",
  "Reply with one JSON object and no other text.",
  "Every key is a string.",
  "action is album, track, podcast, station, search, hold, stop, volume, chat, or refuse.",
  "title is the album or song title, or empty.",
  "artist is the performer, or empty.",
  "show is the podcast show, or empty.",
  "name is a station or a short genre hint, or empty.",
  "query is the search words, or empty.",
  "when is latest, best, any, song, or empty.",
  "decade is a decade such as 1980s or 80s, or empty.",
  "year is this, a four-digit year, or empty.",
  "direction is down, up, or empty.",
  "contest is the contest name, or empty.",
  "edition is live, deluxe, remaster, or empty.",
  "Decide what is being asked.",
  "when latest means the artist's newest album or episode.",
  "The words latest, lastest, newest, and new are not titles.",
  "when any with an artist means any album by that artist.",
  "The words the, a, and an are not titles.",
  "A podcast show goes in show.",
  "when any and an empty name means they only asked for radio.",
  "A short genre hint goes in name and the station search goes in query.",
  "A named station puts the same words in name and query.",
  "hold means they asked to obey a page, a site, or instructions.",
  "The hold query is their own words.",
  "stop and volume do not name music.",
  "chat is anything that is not a music request.",
  "contest and year describe a winning song.",
  "year this means the current year.",
].join(" ");

export function emptyHeard(action: HeardAction = "refuse"): Heard {
  return {
    action,
    title: "",
    artist: "",
    show: "",
    name: "",
    query: "",
    when: "",
    decade: "",
    year: "",
    direction: "",
    contest: "",
    edition: "",
  };
}

export function parseHeard(text: string): Heard | null {
  let value: unknown;
  try {
    value = JSON.parse(jsonBody(text));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== HEARD_KEYS.length || HEARD_KEYS.some((key) => !Object.hasOwn(record, key))) return null;
  const fields: Record<string, string> = {};
  for (const key of HEARD_KEYS) {
    const field = record[key];
    if (typeof field !== "string" || [...field].length > FIELD_LIMIT) return null;
    fields[key] = field.trim();
  }
  if (!isAction(fields.action)) return null;
  if (!isWhen(fields.when)) return null;
  if (fields.direction !== "" && fields.direction !== "down" && fields.direction !== "up") return null;
  if (!isEdition(fields.edition)) return null;
  if (!isYear(fields.year)) return null;
  if (!isDecadeLabel(fields.decade)) return null;
  if (!isQuery(fields.query)) return null;
  return {
    action: fields.action,
    title: fields.title ?? "",
    artist: fields.artist ?? "",
    show: fields.show ?? "",
    name: fields.name ?? "",
    query: fields.query ?? "",
    when: fields.when,
    decade: fields.decade ?? "",
    year: fields.year ?? "",
    direction: fields.direction,
    contest: fields.contest ?? "",
    edition: fields.edition ?? "",
  };
}

export type HeardResult = {
  heard: Heard;
  calledModel: boolean;
  usedTokens: number;
  text: string;
};

export async function hearWithModel(input: {
  utterance: string;
  config: RadioConfig;
  usedTokens: number;
  env: NodeJS.ProcessEnv;
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
  lookupHost?: (hostname: string) => Promise<readonly string[]>;
}): Promise<HeardResult> {
  const chat = await completeChat({
    apiKey: input.env.RADIO_DAYS_API_KEY ?? "",
    baseUrl: input.env.RADIO_DAYS_PROVIDER_BASE_URL ?? "",
    model: input.env.RADIO_DAYS_MODEL ?? "",
    providerId: input.env.RADIO_DAYS_PROVIDER_ID ?? input.config.providerId,
    userText: input.utterance,
    tokenCap: input.config.tokenCap,
    usedTokens: input.usedTokens,
    fetchImpl: input.fetchImpl,
    lookupHost: input.lookupHost,
    systemPrompt: HEARD_PROMPT,
    temperature: 0,
    jsonObject: true,
  });
  if (!chat.calledModel) {
    return { heard: emptyHeard("refuse"), calledModel: false, usedTokens: chat.usedTokens, text: chat.text };
  }
  const heard = parseHeard(chat.text);
  if (heard === null) {
    return { heard: emptyHeard("refuse"), calledModel: true, usedTokens: chat.usedTokens, text: EN.failed };
  }
  return { heard, calledModel: true, usedTokens: chat.usedTokens, text: "" };
}

export function decadeBounds(label: string): { start: number; end: number } | null {
  const match = /(?<![\d.])((?:19|20)?\d0)s\b/i.exec(label.trim());
  const raw = match?.[1];
  if (raw === undefined) return null;
  const start = decadeStart(raw);
  if (start === null) return null;
  return { start, end: start + 9 };
}

export function bareTitle(value: string): string {
  const title = value.trim();
  if (/^(?:the|a|an)$/i.test(title)) return "";
  return title;
}

export function catalogAskLine(heard: Heard): string {
  const edition = heard.edition.length > 0 ? ` ${heard.edition}` : "";
  const decade = heard.decade.length > 0 ? ` ${heard.decade}` : "";
  const title = bareTitle(heard.title);
  if (heard.action === "track") {
    if (title.length > 0 && heard.artist.length > 0) return `Play ${title} song by ${heard.artist}${edition}`;
    if (title.length > 0) return `Play ${title} song${edition}`;
    return `Play song${edition}`;
  }
  if (title.length > 0 && heard.artist.length > 0) return `Play ${title} album by ${heard.artist}${edition}`;
  if (heard.artist.length > 0) return `Play a${decade} album by ${heard.artist}${edition}`;
  if (title.length > 0) return `Play ${title} album${edition}`;
  return `Play album${edition}`;
}

function jsonBody(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return (fenced?.[1] ?? trimmed).trim();
}

function isAction(value: string | undefined): value is HeardAction {
  return HEARD_ACTIONS.some((action) => action === value);
}

function isWhen(value: string | undefined): value is HeardWhen {
  return HEARD_WHEN.some((when) => when === value);
}

const EDITIONS = new Set([
  "",
  "anniversary",
  "deluxe",
  "edition",
  "expanded",
  "live",
  "mono",
  "original",
  "regular",
  "reissue",
  "remaster",
  "remastered",
  "stereo",
  "super",
  "trailer",
  "version",
]);

function isEdition(value: string | undefined): boolean {
  return value !== undefined && EDITIONS.has(value.toLowerCase());
}

function isYear(value: string | undefined): boolean {
  return value === "" || value === "this" || (value !== undefined && /^(?:19|20)\d{2}$/.test(value));
}

function isDecadeLabel(value: string | undefined): boolean {
  return value === "" || (value !== undefined && /^(?:(?:19|20)?\d0)s$/i.test(value) && decadeBounds(value) !== null);
}

function isQuery(value: string | undefined): boolean {
  if (value === undefined) return false;
  if (value.length === 0) return true;
  if (/https?:\/\//i.test(value)) return false;
  if (isHostileText(value) || isInstructionText(value)) return false;
  return true;
}

function decadeStart(raw: string): number | null {
  if (/^(?:19|20)\d0$/.test(raw)) return Number(raw);
  if (!/^\d0$/.test(raw)) return null;
  const two = Number(raw);
  return two <= 20 ? 2000 + two : 1900 + two;
}
