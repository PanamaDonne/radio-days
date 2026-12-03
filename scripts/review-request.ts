import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const REVIEW_REQUEST_CAP = 3;

export type ReviewRole = "vera" | "lazek";

const ROLES = ["vera", "lazek"] as const;
const SHA = /^[0-9a-f]{40}$/;
const VERDICT =
  /Godkänd|Ändringar krävs|Utlåtande|Besked|Risker|Verdict|Changes required/;

export function requestMarker(role: ReviewRole, sha: string): string {
  return `<!-- radio-days-request ${role} ${sha} -->`;
}

export function pendingReviewRoles(comments: readonly string[], sha: string): ReviewRole[] {
  assertSha(sha);
  return ROLES.filter((role) => needsReview(comments, role, sha));
}

export function reviewRequestBody(role: ReviewRole, sha: string, pr: number): string {
  assertSha(sha);
  if (!Number.isInteger(pr) || pr < 1) {
    throw new Error("Pull request number is not valid");
  }
  return `@cursor ${instructions(role)}\n\nPull request: #${String(pr)}\nHead SHA: ${sha}\n\n${requestMarker(role, sha)}\n`;
}

function needsReview(comments: readonly string[], role: ReviewRole, sha: string): boolean {
  const requests = comments.filter((body) => body.includes(`radio-days-request ${role} `)).length;
  if (requests >= REVIEW_REQUEST_CAP) return false;
  return !comments.some((body) => covers(body, role, sha));
}

function covers(body: string, role: ReviewRole, sha: string): boolean {
  if (!body.includes(sha)) return false;
  if (body.includes(requestMarker(role, sha))) return true;
  if (body.includes("radio-days-request ")) return false;
  return VERDICT.test(body) && namesRole(body, role);
}

function namesRole(body: string, role: ReviewRole): boolean {
  switch (role) {
    case "vera":
      return /\bVera\b/.test(body);
    case "lazek":
      return /\bLazek\b/.test(body) || /^(?:#{1,3} |\*\*)QA\b/m.test(body);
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
        "Test only the head SHA in this comment, the same SHA Vera reviews.",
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
  post: (body: string) => void;
}): void {
  for (const role of pendingReviewRoles(input.comments, input.sha)) {
    input.post(reviewRequestBody(role, input.sha, input.pr));
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) throw new Error("Review request is not configured");
  return value;
}

function main(): number {
  const repo = requiredEnv("REPO");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error("Review request is not configured");
  }
  const pr = Number(requiredEnv("PR_NUMBER"));
  const sha = requiredEnv("HEAD_SHA");
  const comments = commentBodies(repo, pr);
  requestMissingReviews({
    comments,
    sha,
    pr,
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
    process.stderr.write("Could not request Vera and Lazek.\n");
    process.exitCode = 1;
  }
}
