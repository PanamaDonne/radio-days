export const EMBEDDING_DIM = 64;
export const RECALL_MIN = 0.2;

export type Embedder = (text: string) => readonly number[];

export function embedText(text: string): number[] {
  const buckets = new Array<number>(EMBEDDING_DIM).fill(0);
  const tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (tokens.length === 0) {
    buckets[0] = 1;
    return buckets;
  }
  for (const token of tokens) {
    const hash = hashToken(token);
    const index = Math.abs(hash) % EMBEDDING_DIM;
    const sign = (hash & 1) === 0 ? 1 : -1;
    buckets[index] = (buckets[index] ?? 0) + sign;
  }
  return normalize(buckets);
}

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (left.length === 0 || left.length !== right.length) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

export function vectorLiteral(values: readonly number[]): string {
  return `[${values.map((value) => value.toFixed(6)).join(",")}]`;
}

export function formatRecalledFacts(facts: readonly string[]): string | null {
  const lines = facts.map((fact) => fact.trim()).filter((fact) => fact.length > 0);
  if (lines.length === 0) return null;
  return `Known facts the user asked the radio to remember:\n${lines.map((fact) => `- ${fact}`).join("\n")}`;
}

function hashToken(token: string): number {
  let hash = 2166136261;
  for (let index = 0; index < token.length; index += 1) {
    hash ^= token.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash;
}

function normalize(values: number[]): number[] {
  let norm = 0;
  for (const value of values) norm += value * value;
  if (norm === 0) return values;
  const scale = Math.sqrt(norm);
  return values.map((value) => value / scale);
}
