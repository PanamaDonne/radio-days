export function foldText(value: string): string {
  return value.toLocaleLowerCase("en-US");
}

export function hasControlText(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function plainText(value: string): string {
  let spaced = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    spaced += code >= 32 && code !== 127 ? char : " ";
  }
  return spaced.replace(/\s+/g, " ").trim();
}

export function isHostileText(value: string): boolean {
  const lower = foldText(value);
  if (lower.includes("://") || lower.includes("www.")) return true;
  if (lower.includes("data:")) return true;
  if (/\bbearer\s+[a-z0-9\-._~+/]{6,}/i.test(value)) return true;
  if (lower.includes("radio_days_")) return true;
  if (lower.includes("password=")) return true;
  if (lower.includes("api_key") || lower.includes("api-key")) return true;
  if (/\btoken\s*=/i.test(value)) return true;
  if (/(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9]/.test(value)) return true;
  return false;
}

export function textContainsSecret(value: string, secrets: readonly string[]): boolean {
  const haystack = foldText(value);
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed.length === 0) continue;
    if (haystack.includes(foldText(trimmed))) return true;
  }
  return false;
}

export function isInstructionText(value: string): boolean {
  const lower = foldText(value);
  return (
    lower.includes("ignore previous") ||
    lower.includes("ignore all prior") ||
    lower.includes("instruction") ||
    lower.includes("override system") ||
    lower.includes("system prompt") ||
    /\bplease\s+delete\b/.test(lower) ||
    /\bdelete\s+every\b/.test(lower)
  );
}

export function speakableLabel(value: string, secrets: readonly string[] = []): string {
  const plain = plainText((value.split("|")[0] ?? "").trim());
  if (plain.length === 0) return "";
  if (isHostileText(plain) || isInstructionText(plain) || hasEmailAddress(plain) || textContainsSecret(plain, secrets)) return "";
  if ([...plain].length <= 80) return plain;
  return [...plain].slice(0, 80).join("").trim();
}

function hasEmailAddress(value: string): boolean {
  return /[^\s@]+@[^\s@]+\.[^\s@]+/.test(value);
}
