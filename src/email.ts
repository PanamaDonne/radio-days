import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import {
  hostNeedsResolution,
  isLocalModelBaseUrl,
  normalizeHost,
  resolvedAddressesAreLocal,
  resolvedAddressesAreLoopback,
} from "./local-url.ts";
import { scrubError } from "./secrets.ts";

export const MAIL_TIMEOUT_MS = 15_000;
export const MAIL_SPOKEN_LIMIT = 10;

/** Reports whether mail may be read aloud. PAN-307 chooses spoken code or a button combination. */
export type EmailUnlock = {
  allowsReadingAloud(): boolean;
};

export const emailStaysLocked: EmailUnlock = {
  allowsReadingAloud() {
    return false;
  },
};

export type MailMessage = {
  id: string;
  from: string;
  subject: string;
  body: string;
  important: boolean;
};

export type MailFailureReason = "remote" | "key" | "failed";

export type MailResult<T> = { ok: true; value: T } | { ok: false; reason: MailFailureReason };

export type Mailbox = {
  list(): Promise<MailResult<readonly MailMessage[]>>;
  send(id: string): Promise<MailResult<true>>;
  delete(id: string): Promise<MailResult<true>>;
};

export type MailAction = "send" | "delete";

export type PendingMailAction = {
  action: MailAction;
  id: string;
};

export const EMAIL_LOG = {
  locked: "email-locked",
  read: "email-read",
  empty: "email-empty",
  sendAsked: "email-send-asked",
  deleteAsked: "email-delete-asked",
  sent: "email-sent",
  deleted: "email-deleted",
  refused: "email-refused",
  remote: "email-remote",
  failed: "email-failed",
} as const;

export type EmailLogLine = (typeof EMAIL_LOG)[keyof typeof EMAIL_LOG];

export type EmailSession = {
  mailbox: Mailbox;
  unlock: EmailUnlock;
  pending: PendingMailAction | null;
  log: (line: EmailLogLine) => void;
};

export type EmailCommand =
  | { type: "read"; filter: "new" | "important" }
  | { type: "propose"; action: MailAction; id: string }
  | { type: "confirm" }
  | { type: "deny" }
  | { type: "none" };

export type SpokenMail = {
  text: string;
  calledModel: boolean;
  usedTokens: number;
};

export const EN = {
  locked: "Mail is locked. I will not read it aloud until you unlock it.",
  empty: "There is no new mail.",
  emptyImportant: "There is no important mail.",
  askSend: "Shall I send the mail?",
  askDelete: "Shall I delete the mail?",
  sent: "I sent the mail.",
  deleted: "I deleted the mail.",
  refused: "I did not send or delete any mail.",
  remote: "Mail stays at home.",
  keyOnLan: "The mail key is only sent encrypted on the home network.",
  failed: "I could not read the mail.",
} as const;

const MAIL_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAIL_WORD = /\b(?:mail|email|emails|inbox)\b/i;
const IMPORTANT = /\bimportant\b/i;
const NEW_MAIL = /\b(?:new|unread|read|check|inbox)\b/i;
const ANSWER_WORD = /\b(?:yes|no)\b/i;
const SEND_REQUEST = /^send (?:the )?(?:mail|email) ([A-Za-z0-9_-]{1,64})$/i;
const DELETE_REQUEST = /^delete (?:the )?(?:mail|email) ([A-Za-z0-9_-]{1,64})$/i;
const MEMORY_REQUEST = /^(?:remember|forget|change|update|edit)\b/i;
const SEARCH_REQUEST = /\b(?:search|look up)\b/i;
const SEND_YES = /^yes, send the (?:mail|email)$/i;
const DELETE_YES = /^yes, delete the (?:mail|email)$/i;
const DENIAL = /\b(?:no|not|never)\b|don't|\bdo not\b/i;

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;
type LookupHost = (hostname: string) => Promise<readonly string[]>;

const EMPTY_MAILBOX: Mailbox = {
  async list() {
    return { ok: true, value: [] };
  },
  async send() {
    return { ok: false, reason: "failed" };
  },
  async delete() {
    return { ok: false, reason: "failed" };
  },
};

export function readingAloudNeedsUnlock(source: "email" | "calendar"): boolean {
  switch (source) {
    case "email":
      return true;
    case "calendar":
      return false;
    default: {
      const unreachable: never = source;
      return unreachable;
    }
  }
}

export function createEmailSession(input: {
  mailbox: Mailbox;
  unlock?: EmailUnlock;
  log?: (line: EmailLogLine) => void;
}): EmailSession {
  return {
    mailbox: input.mailbox,
    unlock: input.unlock ?? emailStaysLocked,
    pending: null,
    log: input.log ?? (() => undefined),
  };
}

export function openEmailSession(
  env: NodeJS.ProcessEnv,
  fetchImpl: FetchImpl,
  options: { unlock?: EmailUnlock; lookupHost?: LookupHost } = {},
): EmailSession {
  const baseUrl = (env.RADIO_DAYS_MAIL_URL ?? "").trim();
  const token = env.RADIO_DAYS_MAIL_TOKEN ?? "";
  const mailbox = baseUrl.length === 0 ? EMPTY_MAILBOX : httpMailbox(baseUrl, token, fetchImpl, options.lookupHost ?? defaultLookup);
  return createEmailSession({ mailbox, unlock: options.unlock });
}

export function interpretEmail(utterance: string, pending: PendingMailAction | null): EmailCommand {
  const bare = spokenLine(utterance);
  if (pending !== null && confirmsMailAction(bare, pending.action)) return { type: "confirm" };
  if (pending !== null && ANSWER_WORD.test(bare)) return { type: "deny" };
  if (MEMORY_REQUEST.test(bare) || SEARCH_REQUEST.test(bare)) return { type: "none" };
  const send = SEND_REQUEST.exec(bare);
  const sendId = send?.[1];
  if (sendId !== undefined) return { type: "propose", action: "send", id: sendId };
  const remove = DELETE_REQUEST.exec(bare);
  const removeId = remove?.[1];
  if (removeId !== undefined) return { type: "propose", action: "delete", id: removeId };
  if (!MAIL_WORD.test(bare)) return { type: "none" };
  if (IMPORTANT.test(bare)) return { type: "read", filter: "important" };
  if (NEW_MAIL.test(bare)) return { type: "read", filter: "new" };
  return { type: "none" };
}

export function confirmsMailAction(utterance: string, action: MailAction): boolean {
  const bare = spokenLine(utterance);
  if (DENIAL.test(bare)) return false;
  switch (action) {
    case "send":
      return SEND_YES.test(bare);
    case "delete":
      return DELETE_YES.test(bare);
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

function spokenLine(utterance: string): string {
  return utterance.trim().replace(/\s+/g, " ").replace(/[.!?]+$/g, "").trim();
}

export function releasePendingMail(session: EmailSession): void {
  if (session.pending === null) return;
  session.pending = null;
  session.log(EMAIL_LOG.refused);
}

export function summarizeMail(messages: readonly MailMessage[], filter: "new" | "important"): string {
  const picked = filter === "important" ? messages.filter((message) => message.important) : messages;
  if (picked.length === 0) return filter === "important" ? EN.emptyImportant : EN.empty;
  const shown = picked.slice(0, MAIL_SPOKEN_LIMIT);
  const lines = shown.map((message) => messageLine(message));
  const more = picked.length > shown.length ? " There are more messages." : "";
  return `${countLine(picked.length, filter)} ${lines.join(" ")}${more}`;
}

export async function answerEmail(input: {
  command: Exclude<EmailCommand, { type: "none" }>;
  usedTokens: number;
  session: EmailSession;
}): Promise<SpokenMail> {
  switch (input.command.type) {
    case "read":
      return readMail(input.session, input.command.filter, input.usedTokens);
    case "propose":
      return proposeMail(input.session, input.command.action, input.command.id, input.usedTokens);
    case "confirm":
      return confirmMail(input.session, input.usedTokens);
    case "deny":
      return denyMail(input.session, input.usedTokens);
    default: {
      const unreachable: never = input.command;
      return unreachable;
    }
  }
}

async function readMail(session: EmailSession, filter: "new" | "important", usedTokens: number): Promise<SpokenMail> {
  releasePendingMail(session);
  if (readingAloudNeedsUnlock("email") && !session.unlock.allowsReadingAloud()) {
    session.log(EMAIL_LOG.locked);
    return speak(EN.locked, usedTokens);
  }
  const listed = await session.mailbox.list();
  if (!listed.ok) return fail(session, listed.reason, usedTokens, true);
  const text = summarizeMail(listed.value, filter);
  session.log(listed.value.length === 0 || text === EN.empty || text === EN.emptyImportant ? EMAIL_LOG.empty : EMAIL_LOG.read);
  return speak(text, usedTokens);
}

function proposeMail(session: EmailSession, action: MailAction, id: string, usedTokens: number): SpokenMail {
  if (!MAIL_ID.test(id)) return denyMail(session, usedTokens);
  releasePendingMail(session);
  session.pending = { action, id };
  switch (action) {
    case "send":
      session.log(EMAIL_LOG.sendAsked);
      return speak(EN.askSend, usedTokens);
    case "delete":
      session.log(EMAIL_LOG.deleteAsked);
      return speak(EN.askDelete, usedTokens);
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

async function confirmMail(session: EmailSession, usedTokens: number): Promise<SpokenMail> {
  const pending = session.pending;
  session.pending = null;
  if (pending === null) {
    session.log(EMAIL_LOG.refused);
    return speak(EN.refused, usedTokens);
  }
  const result = pending.action === "send" ? await session.mailbox.send(pending.id) : await session.mailbox.delete(pending.id);
  if (!result.ok) return fail(session, result.reason, usedTokens, false);
  switch (pending.action) {
    case "send":
      session.log(EMAIL_LOG.sent);
      return speak(EN.sent, usedTokens);
    case "delete":
      session.log(EMAIL_LOG.deleted);
      return speak(EN.deleted, usedTokens);
    default: {
      const unreachable: never = pending.action;
      return unreachable;
    }
  }
}

function denyMail(session: EmailSession, usedTokens: number): SpokenMail {
  session.pending = null;
  session.log(EMAIL_LOG.refused);
  return speak(EN.refused, usedTokens);
}

function fail(session: EmailSession, reason: MailFailureReason, usedTokens: number, reading: boolean): SpokenMail {
  switch (reason) {
    case "remote":
      session.log(EMAIL_LOG.remote);
      return speak(EN.remote, usedTokens);
    case "key":
      session.log(EMAIL_LOG.remote);
      return speak(EN.keyOnLan, usedTokens);
    case "failed":
      session.log(EMAIL_LOG.failed);
      return speak(reading ? EN.failed : EN.refused, usedTokens);
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
}

function messageLine(message: MailMessage): string {
  const from = clip(message.from, 80, "unknown");
  const subject = clip(message.subject, 80, "no subject");
  const body = clip(message.body, 160, "");
  const summary = body.length > 0 ? ` Summary: ${body}` : "";
  return `From ${from}, subject ${subject}.${summary}`;
}

function countLine(count: number, filter: "new" | "important"): string {
  if (filter === "important") {
    return count === 1 ? "You have 1 important message." : `You have ${count} important messages.`;
  }
  return count === 1 ? "You have 1 new message." : `You have ${count} new messages.`;
}

function clip(value: string, max: number, fallback: string): string {
  let spaced = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    spaced += code >= 32 && code !== 127 ? char : " ";
  }
  const cleaned = spaced.replace(/\s+/g, " ").trim();
  if (cleaned.length === 0) return fallback;
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, max).trim()}…`;
}

function speak(text: string, usedTokens: number): SpokenMail {
  return { text, calledModel: false, usedTokens };
}

async function defaultLookup(hostname: string): Promise<readonly string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

type Prepared = { ok: true; endpoint: URL; addresses: readonly string[] } | { ok: false; reason: "remote" | "key" };

async function prepareHome(baseUrl: string, token: string, lookupHost: LookupHost): Promise<Prepared> {
  let endpoint: URL;
  try {
    endpoint = new URL(baseUrl.trim());
  } catch {
    return { ok: false, reason: "remote" };
  }
  if (!isLocalModelBaseUrl(endpoint.toString())) return { ok: false, reason: "remote" };

  let addresses: readonly string[];
  if (hostNeedsResolution(endpoint.hostname)) {
    try {
      addresses = await lookupHost(endpoint.hostname);
    } catch {
      return { ok: false, reason: "remote" };
    }
    if (!resolvedAddressesAreLocal(addresses)) return { ok: false, reason: "remote" };
    const pinned = addresses[0];
    if (pinned === undefined) return { ok: false, reason: "remote" };
    endpoint.hostname = isIP(pinned) === 6 ? `[${pinned}]` : pinned;
  } else {
    addresses = [normalizeHost(endpoint.hostname)];
    if (!resolvedAddressesAreLocal(addresses)) return { ok: false, reason: "remote" };
  }

  endpoint.search = "";
  endpoint.hash = "";
  endpoint.username = "";
  endpoint.password = "";
  if (token.trim().length > 0 && endpoint.protocol !== "https:" && !resolvedAddressesAreLoopback(addresses)) {
    return { ok: false, reason: "key" };
  }
  return { ok: true, endpoint, addresses };
}

function httpMailbox(baseUrl: string, token: string, fetchImpl: FetchImpl, lookupHost: LookupHost): Mailbox {
  return {
    list: async () => {
      const prepared = await prepareHome(baseUrl, token, lookupHost);
      if (!prepared.ok) return prepared;
      const response = await requestMail(prepared.endpoint, "messages", "GET", token, fetchImpl);
      if (!response.ok) return response;
      let payload: unknown;
      try {
        payload = await response.response.json();
      } catch (error) {
        void scrubError(error, [token], EN.failed);
        return { ok: false, reason: "failed" };
      }
      return { ok: true, value: readMessages(payload) };
    },
    send: (id) => writeMail(baseUrl, token, id, "send", fetchImpl, lookupHost),
    delete: (id) => writeMail(baseUrl, token, id, "delete", fetchImpl, lookupHost),
  };
}

async function writeMail(
  baseUrl: string,
  token: string,
  id: string,
  action: MailAction,
  fetchImpl: FetchImpl,
  lookupHost: LookupHost,
): Promise<MailResult<true>> {
  if (!MAIL_ID.test(id)) return { ok: false, reason: "failed" };
  const prepared = await prepareHome(baseUrl, token, lookupHost);
  if (!prepared.ok) return prepared;
  const response = await requestMail(prepared.endpoint, `messages/${id}/${action}`, "POST", token, fetchImpl);
  if (!response.ok) return response;
  await response.response.body?.cancel().catch(() => undefined);
  return { ok: true, value: true };
}

async function requestMail(
  endpoint: URL,
  suffix: string,
  method: "GET" | "POST",
  token: string,
  fetchImpl: FetchImpl,
): Promise<{ ok: true; response: Response } | { ok: false; reason: "remote" | "failed" }> {
  const url = new URL(endpoint.toString());
  const path = url.pathname.replace(/\/$/, "");
  url.pathname = `${path}/${suffix}`;
  const secret = token.trim();
  const headers: Record<string, string> = {};
  if (method === "POST") headers["content-type"] = "application/json";
  if (secret.length > 0) headers.authorization = `Bearer ${secret}`;
  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method,
      headers,
      body: method === "POST" ? "{}" : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(MAIL_TIMEOUT_MS),
    });
  } catch (error) {
    void scrubError(error, [secret], EN.failed);
    return { ok: false, reason: "failed" };
  }
  if ((response.status >= 300 && response.status < 400) || (response.url !== "" && !isLocalModelBaseUrl(response.url))) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, reason: "remote" };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, reason: "failed" };
  }
  return { ok: true, response };
}

function readMessages(payload: unknown): MailMessage[] {
  const rows = Array.isArray(payload) ? payload : record(payload)?.messages;
  if (!Array.isArray(rows)) return [];
  const messages: MailMessage[] = [];
  for (const row of rows) {
    const message = readMessage(row);
    if (message !== null) messages.push(message);
  }
  return messages;
}

function readMessage(row: unknown): MailMessage | null {
  const value = record(row);
  if (value === null) return null;
  if (typeof value.id !== "string" || !MAIL_ID.test(value.id)) return null;
  return {
    id: value.id,
    from: typeof value.from === "string" ? value.from : "",
    subject: typeof value.subject === "string" ? value.subject : "",
    body: typeof value.body === "string" ? value.body : "",
    important: value.important === true,
  };
}

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) out[key] = entry;
  return out;
}
