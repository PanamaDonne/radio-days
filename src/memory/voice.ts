import { EN } from "../messages.ts";
import { RECALL_MIN, cosineSimilarity, embedText } from "./embed.ts";
import type { MemoryItem, MemoryStore } from "./store.ts";

export const MEMORY_LOG = {
  saved: "memory-saved",
  updated: "memory-updated",
  deleted: "memory-deleted",
  missing: "memory-missing",
  listed: "memory-listed",
} as const;

export type MemoryLogLine = (typeof MEMORY_LOG)[keyof typeof MEMORY_LOG];

export type MemorySession = {
  store: MemoryStore;
  log: (line: MemoryLogLine) => void;
};

export type SpokenReply = {
  text: string;
  calledModel: boolean;
  usedTokens: number;
};

export type MemoryCommand =
  | { type: "remember"; text: string }
  | { type: "list" }
  | { type: "forget"; query: string }
  | { type: "edit"; query: string; text: string }
  | { type: "chat" };

const LIST = new Set([
  "what do you remember",
  "what have you remembered",
  "list memories",
  "list your memories",
  "list the memories",
]);

export function createMemorySession(store: MemoryStore, log: (line: MemoryLogLine) => void = () => undefined): MemorySession {
  return { store, log };
}

export function interpretMemoryCommand(utterance: string): MemoryCommand {
  const bare = utterance.trim().replace(/\s+/g, " ").replace(/[.!?]+$/g, "").trim();
  const lower = bare.toLowerCase();
  if (LIST.has(lower)) return { type: "list" };
  const edit = /^(?:change|update|edit) the memory (.+) to (.+)$/i.exec(bare);
  const editQuery = edit?.[1];
  const editText = edit?.[2];
  if (editQuery !== undefined && editText !== undefined) {
    return { type: "edit", query: editQuery.trim(), text: editText.trim() };
  }
  const forgetMemory = /^delete the memory (.+)$/i.exec(bare);
  const named = forgetMemory?.[1];
  if (named !== undefined) return { type: "forget", query: named.trim() };
  const forget = /^forget (.+)$/i.exec(bare);
  const forgotten = forget?.[1];
  if (forgotten !== undefined) return { type: "forget", query: forgotten.trim() };
  const remember = /^remember (?:that )?(.+)$/i.exec(bare);
  const remembered = remember?.[1];
  if (remembered !== undefined) return { type: "remember", text: remembered.trim() };
  return { type: "chat" };
}

export function findMemory(items: readonly MemoryItem[], query: string): MemoryItem | null {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return null;
  const exact = items.find((item) => item.text.trim().toLowerCase() === needle);
  if (exact !== undefined) return exact;
  const contained = items.filter((item) => {
    const text = item.text.trim().toLowerCase();
    return text.includes(needle) || needle.includes(text);
  });
  const only = contained.length === 1 ? contained[0] : undefined;
  if (only !== undefined) return only;
  let best: MemoryItem | null = null;
  let bestScore = RECALL_MIN;
  const queryVector = embedText(query);
  for (const item of items) {
    const score = cosineSimilarity(queryVector, embedText(item.text));
    if (score > bestScore) {
      best = item;
      bestScore = score;
    }
  }
  return best;
}

export async function answerWithMemory(input: {
  command: string;
  usedTokens: number;
  session: MemorySession;
  reply: (command: string, facts: readonly string[]) => Promise<SpokenReply>;
}): Promise<SpokenReply> {
  const command = interpretMemoryCommand(input.command);
  switch (command.type) {
    case "remember":
      return remember(input.session, command.text, input.usedTokens);
    case "list":
      return listMemories(input.session, input.usedTokens);
    case "forget":
      return forgetMemory(input.session, command.query, input.usedTokens);
    case "edit":
      return editMemory(input.session, command.query, command.text, input.usedTokens);
    case "chat":
      return input.reply(input.command, []);
    default: {
      const unreachable: never = command;
      return unreachable;
    }
  }
}

async function remember(session: MemorySession, text: string, usedTokens: number): Promise<SpokenReply> {
  const saved = await session.store.save({ id: null, kind: "memory", text, consent: true });
  if (!saved.ok) return speak(EN.failed, usedTokens);
  session.log(MEMORY_LOG.saved);
  return speak(EN.memorySaved, usedTokens);
}

async function listMemories(session: MemorySession, usedTokens: number): Promise<SpokenReply> {
  const items = (await session.store.list()).filter((item) => item.kind === "memory");
  session.log(MEMORY_LOG.listed);
  if (items.length === 0) return speak(EN.memoryEmpty, usedTokens);
  return speak(`I remember ${items.map((item) => item.text).join(". ")}.`, usedTokens);
}

async function forgetMemory(session: MemorySession, query: string, usedTokens: number): Promise<SpokenReply> {
  const found = findMemory(await session.store.list(), query);
  if (found === null || found.kind !== "memory") {
    session.log(MEMORY_LOG.missing);
    return speak(EN.memoryMissing, usedTokens);
  }
  const removed = await session.store.delete(found.id);
  if (!removed) return speak(EN.failed, usedTokens);
  session.log(MEMORY_LOG.deleted);
  return speak(EN.memoryForgotten, usedTokens);
}

async function editMemory(session: MemorySession, query: string, text: string, usedTokens: number): Promise<SpokenReply> {
  const found = findMemory(await session.store.list(), query);
  if (found === null || found.kind !== "memory") {
    session.log(MEMORY_LOG.missing);
    return speak(EN.memoryMissing, usedTokens);
  }
  const saved = await session.store.save({ id: found.id, kind: "memory", text, consent: true });
  if (!saved.ok) return speak(EN.failed, usedTokens);
  session.log(MEMORY_LOG.updated);
  return speak(EN.memoryUpdated, usedTokens);
}

function speak(text: string, usedTokens: number): SpokenReply {
  return { text, calledModel: false, usedTokens };
}
