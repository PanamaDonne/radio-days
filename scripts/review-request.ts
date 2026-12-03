import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const VERA_AUTHOR = "PanamaDonne";
export const VERA_APP = "cursor";

const SHA = /^[0-9a-f]{40}$/;

export type PullComment = {
  id: number;
  body: string;
  author: string;
  app: string | null;
};

export function shouldStartLazek(comment: PullComment, sha: string): boolean {
  if (!SHA.test(sha)) return false;
  if (comment.author !== VERA_AUTHOR || comment.app !== VERA_APP) return false;
  if (!comment.body.includes(sha) || !opensWithVera(comment.body)) return false;
  const line = utlatandeLine(comment.body);
  return line !== undefined && startsWithWord(line, "Godkänd");
}

export function lazekRoutinePayload(input: {
  repo: string;
  pr: number;
  sha: string;
  commentId: number;
}): string {
  return JSON.stringify({
    repo: input.repo,
    pullRequest: input.pr,
    sha: input.sha,
    commentId: input.commentId,
  });
}

export function routineWebhookUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Lazek routine is not configured");
  }
  if (url.protocol !== "https:" || url.username.length > 0 || url.password.length > 0) {
    throw new Error("Lazek routine is not configured");
  }
  return url;
}

export function commentFromEvent(event: unknown): PullComment {
  if (typeof event !== "object" || event === null || !("comment" in event)) {
    throw new Error("Review request is not configured");
  }
  const comment = event.comment;
  if (typeof comment !== "object" || comment === null) {
    throw new Error("Review request is not configured");
  }
  if (!("id" in comment) || typeof comment.id !== "number" || !Number.isInteger(comment.id) || comment.id < 1) {
    throw new Error("Review request is not configured");
  }
  if (!("body" in comment) || typeof comment.body !== "string") {
    throw new Error("Review request is not configured");
  }
  if (!("user" in comment) || typeof comment.user !== "object" || comment.user === null || !("login" in comment.user) || typeof comment.user.login !== "string") {
    throw new Error("Review request is not configured");
  }
  return {
    id: comment.id,
    body: comment.body,
    author: comment.user.login,
    app: appSlug(comment),
  };
}

export function pullRequestArgs(repo: string, pr: number): string[] {
  return [
    "api",
    `repos/${repo}/pulls/${String(pr)}`,
    "--jq",
    "{sha:.head.sha,draft:.draft,headRepo:.head.repo.full_name}",
  ];
}

export function reviewSha(repo: string, payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) throw new Error("GitHub request failed");
  const sha = "sha" in payload ? payload.sha : undefined;
  const draft = "draft" in payload ? payload.draft : undefined;
  const headRepo = "headRepo" in payload ? payload.headRepo : undefined;
  if (typeof draft !== "boolean") throw new Error("GitHub request failed");
  if (headRepo === null) return undefined;
  if (typeof headRepo !== "string" || headRepo.length === 0) throw new Error("GitHub request failed");
  if (typeof sha !== "string" || !SHA.test(sha)) throw new Error("GitHub request failed");
  if (draft || headRepo !== repo) return undefined;
  return sha;
}

function appSlug(comment: object): string | null {
  if (!("performed_via_github_app" in comment)) return null;
  const app = comment.performed_via_github_app;
  if (app === null) return null;
  if (typeof app !== "object" || !("slug" in app) || typeof app.slug !== "string" || app.slug.length === 0) {
    return null;
  }
  return app.slug;
}

function opensWithVera(body: string): boolean {
  const heading = "## Vera";
  const text = body.trimStart();
  if (!text.startsWith(heading)) return false;
  const next = text.charAt(heading.length);
  return next.length === 0 || !/^[A-Za-z]$/.test(next);
}

function utlatandeLine(body: string): string | undefined {
  const mark = "Utlåtande";
  for (const line of body.split("\n")) {
    const at = line.indexOf(mark);
    if (at < 0) continue;
    let rest = line.slice(at + mark.length).trim().replace(/^\*+/, "").trim();
    if (rest.startsWith(":")) rest = rest.slice(1).trim();
    rest = rest.replace(/^\*+/, "").trim();
    return rest;
  }
  return undefined;
}

function startsWithWord(text: string, word: string): boolean {
  if (!text.startsWith(word)) return false;
  const next = text.charAt(word.length);
  return next.length === 0 || !/^[A-Za-z]$/.test(next);
}

function ghEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    GH_TOKEN: process.env.GH_TOKEN ?? "",
  };
}

function gh(args: readonly string[]): string {
  const result = spawnSync("gh", [...args], {
    encoding: "utf8",
    env: ghEnv(),
  });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error("GitHub request failed");
  }
  return result.stdout;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) throw new Error("Lazek routine is not configured");
  return value;
}

function assertRepo(repo: string): void {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error("Lazek routine is not configured");
  }
}

function assertPr(pr: number): void {
  if (!Number.isInteger(pr) || pr < 1) throw new Error("Pull request number is not valid");
}

function readEvent(): unknown {
  const path = process.env.GITHUB_EVENT_PATH;
  if (path === undefined || path.length === 0) throw new Error("Lazek routine is not configured");
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

async function postRoutine(url: URL, token: string, body: string): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body,
  });
  if (!response.ok) throw new Error("Could not start Lazek");
}

async function main(): Promise<number> {
  const repo = requiredEnv("REPO");
  assertRepo(repo);
  const pr = Number(requiredEnv("PR_NUMBER"));
  assertPr(pr);
  const comment = commentFromEvent(readEvent());
  const sha = reviewSha(repo, JSON.parse(gh(pullRequestArgs(repo, pr))) as unknown);
  if (sha === undefined || !shouldStartLazek(comment, sha)) return 0;
  const url = routineWebhookUrl(requiredEnv("LAZEK_ROUTINE_URL"));
  const token = requiredEnv("LAZEK_ROUTINE_TOKEN");
  await postRoutine(url, token, lazekRoutinePayload({ repo, pr, sha, commentId: comment.id }));
  return 0;
}

const entry = process.argv[1];
if (entry !== undefined && fileURLToPath(import.meta.url) === entry) {
  try {
    process.exitCode = await main();
  } catch {
    process.stderr.write("Could not start Lazek.\n");
    process.exitCode = 1;
  }
}
