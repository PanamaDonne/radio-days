export function spokenPlainText(text: string): string {
  let spoken = text.replace(/\r/g, "");
  spoken = spoken.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  spoken = spoken.replace(/https?:\/\/\S+/gi, "");
  spoken = spoken.replace(/[*_`#]+/g, "");
  spoken = spoken.replace(/^\s*[-+]\s+/gm, "");
  spoken = spoken.replace(/^\s*\d+\.\s+/gm, "");
  spoken = spoken.replace(/[<>]/g, "");
  return spoken.replace(/\s+/g, " ").trim();
}
