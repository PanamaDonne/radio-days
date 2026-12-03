import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const REVIEW_REQUEST_CAP = 3;

export type ReviewRole = "vera" | "lazek";

export type ReviewTrigger = { kind: "head" } | { kind: "comment"; body: string };

const SHA = /^[0-9a-f]{40}$/;

export function requestMarker(role: ReviewRole, sha: string): string {
  return `<!-- radio-days-request ${role} ${sha} -->`;
}

export function pendingReviewRoles(
  comments: readonly string[],
  sha: string,
  trigger: ReviewTrigger,
): ReviewRole[] {
  assertSha(sha);
  switch (trigger.kind) {
    case "head":
      return needsReview(comments, "vera", sha) ? ["vera"] : [];
    case "comment":
      if (!isVeraApproval(trigger.body, sha)) return [];
      return needsReview(comments, "lazek", sha) ? ["lazek"] : [];
    default: {
      const unreachable: never = trigger;
      return unreachable;
    }
  }
}

export function reviewRequestBody(role: ReviewRole, sha: string, pr: number): string {
  assertSha(sha);
  assertPr(pr);
  return `@cursor ${instructions(role)}\n\nPull request: #${String(pr)}\nHead SHA: ${sha}\n\n${requestMarker(role, sha)}\n`;
}

export function reviewTrigger(eventName: string, event: unknown): ReviewTrigger {
  switch (eventName) {
    case "pull_request":
      return { kind: "head" };
    case "issue_comment":
      return { kind: "comment", body: commentBody(event) };
    default:
      throw new Error("Review request is not configured");
  }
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

function needsReview(comments: readonly string[], role: ReviewRole, sha: string): boolean {
  const requests = comments.filter((body) => body.includes(`radio-days-request ${role} `)).length;
  if (requests >= REVIEW_REQUEST_CAP) return false;
  return !comments.some((body) => covers(body, role, sha));
}

function covers(body: string, role: ReviewRole, sha: string): boolean {
  if (!body.includes(sha)) return false;
  if (body.includes(requestMarker(role, sha))) return true;
  return isRoleVerdict(body, role);
}

function isVeraApproval(body: string, sha: string): boolean {
  if (!body.includes(sha) || !isRoleVerdict(body, "vera")) return false;
  const line = utlatandeLine(body);
  return line !== undefined && startsWithWord(line, "Godkänd");
}

function isRoleVerdict(body: string, role: ReviewRole): boolean {
  if (body.includes("radio-days-request ")) return false;
  return opensWithRole(body, role) && body.includes("Utlåtande");
}

function opensWithRole(body: string, role: ReviewRole): boolean {
  const heading = `## ${roleHeading(role)}`;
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

function roleHeading(role: ReviewRole): string {
  switch (role) {
    case "vera":
      return "Vera";
    case "lazek":
      return "Lazek";
    default: {
      const unreachable: never = role;
      return unreachable;
    }
  }
}

function instructions(role: ReviewRole): string {
  switch (role) {
    case "vera":
      return [
        "You are Vera, the read-only code reviewer.",
        "Review only the head SHA in this comment.",
        "Read `.cursor/skills/vera-lazek-on-push/SKILL.md` and follow it.",
        "Post one review comment on this pull request, then stop.",
        "Do not commit, push, merge, or open another pull request.",
      ].join(" ");
    case "lazek":
      return [
        "You are Lazek, QA.",
        "Test only the head SHA in this comment. Vera has approved that SHA.",
        "Read `.cursor/skills/vera-lazek-on-push/SKILL.md` and follow it.",
        "Post one QA comment on this pull request, then stop.",
        "Do not commit, push, merge, or open another pull request.",
      ].join(" ");
    default: {
      const unreachable: never = role;
      return unreachable;
    }
  }
}

function assertSha(sha: string): void {
  if (!SHA.test(sha)) throw new Error("Head SHA is not valid");
}

function assertPr(pr: number): void {
  if (!Number.isInteger(pr) || pr < 1) throw new Error("Pull request number is not valid");
}

function commentBody(event: unknown): string {
  if (typeof event !== "object" || event === null || !("comment" in event)) {
    throw new Error("Review request is not configured");
  }
  const comment = event.comment;
  if (typeof comment !== "object" || comment === null || !("body" in comment)) {
    throw new Error("Review request is not configured");
  }
  if (typeof comment.body !== "string") throw new Error("Review request is not configured");
  return comment.body;
}

function ghEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    GH_TOKEN: process.env.GH_TOKEN ?? "",
  };
}

function gh(args: readonly string[], input?: string): string {
  const result = spawnSync("gh", [...args], {
    input,
    encoding: "utf8",
    env: ghEnv(),
  });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error("GitHub request failed");
  }
  return result.stdout;
}

export function commentListArgs(repo: string, pr: number): string[] {
  return [
    "api",
    "--paginate",
    `repos/${repo}/issues/${String(pr)}/comments`,
    "--jq",
    ".[] | .body | @json",
  ];
}

export function commentPostArgs(repo: string, pr: number): string[] {
  return ["api", "--method", "POST", `repos/${repo}/issues/${String(pr)}/comments`, "--input", "-"];
}

function commentBodies(repo: string, pr: number): string[] {
  const raw = gh(commentListArgs(repo, pr));
  return raw
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== "string") throw new Error("GitHub request failed");
      return parsed;
    });
}

function postComment(repo: string, pr: number, body: string): void {
  gh(commentPostArgs(repo, pr), JSON.stringify({ body }));
}

export function requestMissingReviews(input: {
  comments: readonly string[];
  sha: string;
  pr: number;
  trigger: ReviewTrigger;
  post: (body: string) => void;
}): void {
  for (const role of pendingReviewRoles(input.comments, input.sha, input.trigger)) {
    input.post(reviewRequestBody(role, input.sha, input.pr));
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) throw new Error("Review request is not configured");
  return value;
}

function readEvent(): unknown {
  const path = process.env.GITHUB_EVENT_PATH;
  if (path === undefined || path.length === 0) throw new Error("Review request is not configured");
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

function resolveHead(repo: string, pr: number, trigger: ReviewTrigger): string | undefined {
  switch (trigger.kind) {
    case "head":
      return requiredEnv("HEAD_SHA");
    case "comment":
      return reviewSha(repo, JSON.parse(gh(pullRequestArgs(repo, pr))) as unknown);
    default: {
      const unreachable: never = trigger;
      return unreachable;
    }
  }
}

function main(): number {
  const repo = requiredEnv("REPO");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error("Review request is not configured");
  }
  const pr = Number(requiredEnv("PR_NUMBER"));
  assertPr(pr);
  const eventName = requiredEnv("EVENT_NAME");
  const trigger = reviewTrigger(eventName, eventName === "issue_comment" ? readEvent() : undefined);
  const sha = resolveHead(repo, pr, trigger);
  if (sha === undefined) return 0;
  const comments = commentBodies(repo, pr);
  requestMissingReviews({
    comments,
    sha,
    pr,
    trigger,
    post: (body) => {
      postComment(repo, pr, body);
    },
  });
  return 0;
}

const entry = process.argv[1];
if (entry !== undefined && fileURLToPath(import.meta.url) === entry) {
  try {
    process.exitCode = main();
  } catch {
    process.stderr.write("Could not request a review.\n");
    process.exitCode = 1;
  }
}
