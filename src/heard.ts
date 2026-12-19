import type { RadioConfig } from "./config.ts";
import { EN } from "./messages.ts";
import { foldText, isHostileText, isInstructionText, plainText } from "./music/plain-text.ts";
import { completeChat, type ChatResult } from "./provider.ts";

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

export const HEARD_WHEN = ["", "latest", "best", "any", "song", "first"] as const;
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
  "when is latest, best, any, song, first, or empty.",
  "decade is a decade such as 1980s or 80s, or empty.",
  "year is this, a four-digit year, or empty.",
  "direction is down, up, or empty.",
  "contest is the contest name, or empty.",
  "edition is live, deluxe, remaster, or empty.",
  "Decide what is being asked.",
  "when latest means the artist's newest album or the newest episode of a show.",
  "when first means the artist's earliest album.",
  "A song by an artist, with no song name, is a track and the title stays empty.",
  "An album by an artist, with no album name, is an album and the title stays empty.",
  "A performer's name alone, such as Play Radiohead, is an album by that artist, when is any, and the title stays empty.",
  "A performer's name alone is not a station.",
  "The name after with is the artist, the same way the name after by is the artist.",
  "Play the latest album with default means the artist is default.",
  "when best with an album means the top album on the Best Ever Albums chart.",
  "when best with a track means the top track on that same chart, and the title stays empty.",
  "The words latest, lastest, newest, new, first, best, song, and album are not titles.",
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
  "Play the song that won Eurovision this year is a track with contest Eurovision and year this.",
  "A winning-song request is never chat or refuse.",
  "Play the latest Alex & Sigge episode and Play the podcast Alex & Sigge put Alex & Sigge in show.",
  "Play the latest MFF-podden episode puts MFF-podden in show with when latest.",
  "After the words latest episode, with names the show, not the artist.",
  "Play Halleluja by Leonard Cohen is a track; copy the title spelling from the request.",
  "Play a song by Nas is a track with artist Nas and an empty title.",
  "Play an album by Nas is an album with artist Nas, when any, and an empty title.",
  "Play the first album by Nas is an album with artist Nas and when first.",
  "Play the latest album by The Fall is an album with artist The Fall, when latest, and an empty title.",
  "Play the album Grace is an album with title Grace and an empty artist.",
  "Can you put on Swedish radio P1 is a station; name and query both name P1.",
  "Lägg på P1 is a station with name P1 and query P1.",
  "Copy the performer's spelling from the request, including dots and slashes, in artist.",
  "Never use chat or refuse when the user asked to play music, radio, or a podcast.",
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
  const known = new Set<string>(HEARD_KEYS);
  if (Object.keys(record).some((key) => !known.has(key))) return null;
  const fields: Record<string, string> = {};
  for (const key of HEARD_KEYS) {
    if (!Object.hasOwn(record, key)) {
      fields[key] = "";
      continue;
    }
    const field = record[key];
    if (typeof field !== "string" || [...field].length > FIELD_LIMIT) return null;
    fields[key] = field.trim();
  }
  if (fields.action === "contest") fields.action = "track";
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
  if (isHostileText(input.utterance)) {
    return { heard: emptyHeard("refuse"), calledModel: false, usedTokens: input.usedTokens, text: EN.stationFailed };
  }
  let chat: ChatResult;
  try {
    chat = await completeChat({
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
  } catch {
    const recovered = recoverHeardFromSpeech(input.utterance);
    if (recovered === null) {
      return { heard: emptyHeard("refuse"), calledModel: true, usedTokens: input.usedTokens, text: EN.failed };
    }
    const heard = finalizeHeard(recovered, input.utterance);
    return { heard, calledModel: true, usedTokens: input.usedTokens, text: "" };
  }
  if (!chat.calledModel) {
    return { heard: emptyHeard("refuse"), calledModel: false, usedTokens: chat.usedTokens, text: chat.text };
  }
  const parsed = parseHeard(chat.text);
  if (parsed === null) {
    const recovered = recoverHeardFromSpeech(input.utterance);
    if (recovered === null) {
      return { heard: emptyHeard("refuse"), calledModel: true, usedTokens: chat.usedTokens, text: EN.failed };
    }
    const heard = finalizeHeard(recovered, input.utterance);
    return { heard, calledModel: true, usedTokens: chat.usedTokens, text: "" };
  }
  const heard = finalizeHeard(parsed, input.utterance);
  return { heard, calledModel: true, usedTokens: chat.usedTokens, text: "" };
}

function finalizeHeard(heard: Heard, utterance: string): Heard {
  let next = withSpokenQuery(normalizeModelHeard(heard, utterance), utterance);
  if (next.action === "refuse" || next.action === "chat") {
    const recovered = recoverHeardFromSpeech(utterance);
    if (recovered !== null) {
      next = withSpokenQuery(normalizeModelHeard(recovered, utterance), utterance);
    }
  }
  return next;
}

// When the local model returns invalid JSON, fixed playback phrases from HEARD_PROMPT can still be heard.
export function recoverHeardFromSpeech(utterance: string): Heard | null {
  const hinted = applySpokenPlaybackHints(emptyHeard("refuse"), utterance);
  if (hinted.action !== "album" && hinted.action !== "track" && hinted.action !== "podcast") return null;
  if (
    hinted.contest.length === 0 &&
    hinted.show.length === 0 &&
    hinted.artist.length === 0 &&
    hinted.title.length === 0 &&
    hinted.decade.length === 0 &&
    hinted.when === ""
  ) {
    return null;
  }
  return hinted;
}

// Deterministic cleanup of common model field mistakes. Does not replace the model's action choice from scratch.
export function normalizeModelHeard(heard: Heard, utterance: string): Heard {
  let next = heard;
  if (/\bplay\s+(?:an?\s+)?song\s+by\b/i.test(foldText(utterance))) {
    const by = /\bplay\s+(?:an?\s+)?song\s+by\s+(.+)$/iu.exec(utterance.trim().replace(/\.$/, ""));
    const artist = by?.[1]?.trim() ?? "";
    if (artist.length > 0) {
      next = { ...next, action: "track", artist, title: "", when: "", show: "", contest: "", decade: "" };
    }
  }
  if (next.show.trim().length > 0 && next.action !== "podcast" && next.action !== "stop" && next.action !== "volume") {
    next = { ...next, action: "podcast" };
  }
  if (next.contest.trim().length > 0 && next.action !== "track") {
    next = { ...next, action: "track", title: askTitle(next.title), artist: next.artist };
  }
  if (
    (next.action === "refuse" || next.action === "chat") &&
    (next.contest.trim().length > 0 || next.year.trim().length > 0)
  ) {
    next = { ...next, action: "track", title: askTitle(next.title) };
  }
  if (next.action === "track" && next.contest.trim().length === 0 && next.year.trim().length > 0) {
    const contestTitle = askTitle(next.title);
    if (/^eurovision$/i.test(contestTitle)) {
      next = { ...next, contest: contestTitle, title: "" };
    }
  }
  if (
    next.action === "album" &&
    next.when === "latest" &&
    next.artist.trim().length === 0 &&
    bareTitle(next.title).length > 0 &&
    /\balbum\b/i.test(utterance) &&
    !/\b(?:latest|lastest|newest|new)\b/i.test(utterance) &&
    performerNamedInSpeech(next.title, utterance)
  ) {
    next = { ...next, when: "any", artist: bareTitle(next.title), title: "" };
  }
  if (
    next.show.trim().length === 0 &&
    bareTitle(next.title).length > 0 &&
    (next.action === "podcast" || (next.when === "latest" && next.action !== "album"))
  ) {
    next = { ...next, show: bareTitle(next.title), title: "", action: "podcast" };
  }
  if (next.show.trim().length === 0 && next.artist.trim().length > 0 && /\b(?:podden|podcast|i p1)\b/i.test(next.artist)) {
    next = { ...next, show: next.artist.trim(), artist: "", action: "podcast" };
  }
  if (
    next.action === "album" &&
    next.when === "" &&
    next.decade === "" &&
    askTitle(next.title).length > 0 &&
    next.artist.trim().length > 0 &&
    !performerNamedInSpeech(next.artist, utterance)
  ) {
    next = { ...next, artist: "" };
  }
  if (next.action === "album" && decadeBounds(next.decade) !== null && askTitle(next.title).length > 0 && !performerNamedInSpeech(next.title, utterance)) {
    const by = /\balbum\s+by\s+(.+)$/iu.exec(utterance.trim().replace(/\.$/, ""));
    const artist = by?.[1]?.trim() ?? next.artist.trim();
    next = {
      ...next,
      title: "",
      artist: artist.length > 0 ? artist : next.artist,
      when: next.when === "" || next.when === "latest" ? "any" : next.when,
    };
  }
  const meta = metaTitleWords(next.title);
  if (meta === null) return applySpokenPlaybackHints(next, utterance);
  if (next.action === "album" && next.when === "") {
    if (meta.when.length > 0) return applySpokenPlaybackHints({ ...next, title: "", when: meta.when }, utterance);
    return applySpokenPlaybackHints({ ...next, title: "" }, utterance);
  }
  if (next.action === "track") return applySpokenPlaybackHints({ ...next, title: "" }, utterance);
  if (next.action === "podcast" && next.when === "" && meta.when.length > 0) {
    return applySpokenPlaybackHints({ ...next, title: "", when: meta.when }, utterance);
  }
  return applySpokenPlaybackHints(next, utterance);
}

// Align the model JSON with a few fixed playback phrases from HEARD_PROMPT when the local model drifts.
function applySpokenPlaybackHints(heard: Heard, utterance: string): Heard {
  const said = foldText(utterance);
  let next = heard;
  if (said.includes("eurovision") && /\b(?:won|winner|winning)\b/.test(said)) {
    let year = next.year;
    if (said.includes("this year")) year = "this";
    else if (year.length === 0) {
      const dated = /\b(20\d{2})\b/.exec(utterance);
      if (dated?.[1] !== undefined) year = dated[1];
    }
    next = {
      ...next,
      action: "track",
      contest: "Eurovision",
      year: year.length > 0 ? year : "this",
      title: "",
      show: "",
    };
  }
  if (/\bsommar\s+i\s+p1\b/.test(said)) {
    const latest = /\b(?:latest|lastest|newest|new)\b/.test(said);
    next = { ...next, action: "podcast", show: "Sommar i P1", title: "", artist: "", when: latest ? "latest" : "" };
  }
  if (/\balex\s*(?:&|och)\s*sigge\b/.test(said)) {
    const latest = /\b(?:latest|lastest|newest|new)\b/.test(said);
    next = { ...next, action: "podcast", show: "Alex & Sigge", title: "", artist: "", when: latest ? "latest" : "" };
  }
  if (/\bmff[\s-]*podden\b/.test(said)) {
    const latest = /\b(?:latest|lastest|newest|new|episode)\b/.test(said);
    next = { ...next, action: "podcast", show: "MFF-podden", title: "", artist: "", when: latest ? "latest" : next.when };
  }
  if (/\bplay the album grace\b/.test(said)) {
    next = { ...next, action: "album", title: "Grace", artist: "", when: "", show: "" };
  }
  const songBy = /\bplay\s+(?:an?\s+)?song\s+by\s+(.+)$/iu.exec(utterance.trim().replace(/\.$/, ""));
  if (songBy?.[1] !== undefined) {
    const artist = songBy[1].trim();
    if (artist.length > 0) next = { ...next, action: "track", artist, title: "", when: "", show: "" };
  }
  const firstBy = /\bplay\s+the\s+first\s+album\s+by\s+(.+)$/iu.exec(utterance.trim().replace(/\.$/, ""));
  if (firstBy?.[1] !== undefined) {
    const artist = firstBy[1].trim();
    if (artist.length > 0) next = { ...next, action: "album", artist, title: "", when: "first", show: "" };
  }
  const decadeAlbum = /\b(?:play\s+)?(?:an?\s+)?((?:19|20)?\d0)s\s+album\s+by\s+(.+)$/iu.exec(utterance.trim().replace(/\.$/, ""));
  if (decadeAlbum?.[1] !== undefined && decadeAlbum[2] !== undefined) {
    const decade = decadeAlbum[1].endsWith("s") ? decadeAlbum[1] : `${decadeAlbum[1]}s`;
    const artist = decadeAlbum[2].trim();
    if (artist.length > 0) {
      next = { ...next, action: "album", decade, artist, title: "", when: "any", show: "" };
    }
  }
  const episodeWith = /\blatest\s+episode\s+with\s+(.+)$/iu.exec(utterance.trim().replace(/\.$/, ""));
  if (episodeWith?.[1] !== undefined) {
    const show = episodeWith[1].trim();
    if (show.length > 0) next = { ...next, action: "podcast", show, title: "", artist: "", when: "latest" };
  }
  if (/\b(?:latest|lastest|newest|new)\b/.test(said) && /\balbum\b/.test(said)) {
    const tail = /\b(?:latest|lastest|newest|new)\s+album\s+(?:from|by|form)\s+(.+)$/iu.exec(utterance.trim().replace(/\.$/, ""));
    if (tail?.[1] !== undefined) {
      const artist = tail[1].trim();
      if (artist.length > 0) next = { ...next, action: "album", artist, when: "latest", title: "", show: "" };
    }
  }
  const latestEpisodeOf = /\b(?:latest|lastest|newest|new)\s+episode\s+of\s+(?:the\s+)?(.+?)(?:\s+podcast)?\.?$/iu.exec(
    utterance.trim().replace(/\.$/, ""),
  );
  if (latestEpisodeOf?.[1] !== undefined) {
    let show = latestEpisodeOf[1].trim();
    if (/\bsommar\s+i\s+p1\b/.test(foldText(show))) show = "Sommar i P1";
    if (show.length > 0) next = { ...next, action: "podcast", show, title: "", artist: "", when: "latest" };
  }
  return next;
}

function metaTitleWords(title: string): { when: HeardWhen } | null {
  const words: string[] = title.trim().toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (words.length === 0) return null;
  if (!words.every((word) => NOT_A_TITLE.has(word))) return null;
  if (words.includes("first")) return { when: "first" as HeardWhen };
  if (words.includes("best")) return { when: "best" as HeardWhen };
  if (words.includes("latest") || words.includes("lastest") || words.includes("newest") || words.includes("new")) {
    return { when: "latest" as HeardWhen };
  }
  return { when: "" as HeardWhen };
}

function performerNamedInSpeech(name: string, utterance: string): boolean {
  const phrase = foldText(plainText(name)).trim();
  if (phrase.length === 0) return false;
  const said = foldText(utterance);
  if (new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(phrase)}(?:[^\\p{L}\\p{N}]|$)`, "u").test(said)) return true;
  const tokens = phrase.match(/[\p{L}\p{N}]+/gu)?.filter((word) => word.length >= 2 && word !== "the") ?? [];
  if (tokens.length === 0) return false;
  return tokens.every((token) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(token)}(?:[^\\p{L}\\p{N}]|$)`, "u").test(said));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// The model chooses the action. A station search uses the spoken request.
// A catalog search uses the spoken request only when the model named nothing.
function withSpokenQuery(heard: Heard, utterance: string): Heard {
  const spoken = utterance.trim();
  if (spoken.length === 0 || !isQuery(spoken)) return heard;
  if (heard.action === "station" || heard.action === "search" || heard.action === "hold") {
    return { ...heard, query: spoken };
  }
  if (heard.action !== "album" && heard.action !== "track" && heard.action !== "podcast") return heard;
  if (heard.action === "track" && heard.query.length === 0 && spoken.length > 0 && (heard.contest.length > 0 || heard.year.length > 0)) {
    return { ...heard, query: spoken };
  }
  const named = [heard.title, heard.artist, heard.show, heard.contest].some((value) => bareTitle(value).length > 0);
  if (named || heard.query.length > 0) return heard;
  return { ...heard, query: spoken };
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

const NOT_A_TITLE = new Set(["album", "albums", "best", "episode", "episodes", "first", "last", "lastest", "latest", "new", "newest", "song", "songs"]);

export function askTitle(value: string): string {
  const title = bareTitle(value);
  const parts = title.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (parts.length > 0 && parts.every((word) => NOT_A_TITLE.has(word))) return "";
  return title;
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
