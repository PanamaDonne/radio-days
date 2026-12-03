import assert from "node:assert/strict";
import test from "node:test";

import {
  VERA_APP,
  VERA_AUTHOR,
  commentFromEvent,
  lazekRoutinePayload,
  pullRequestArgs,
  reviewSha,
  routineWebhookUrl,
  shouldStartLazek,
  type PullComment,
} from "../scripts/review-request.ts";

const SHA = "a".repeat(40);
const NEXT = "b".repeat(40);

function verdict(sha: string, word: string): string {
  return [
    `## Vera: granskning av \`${sha}\``,
    "",
    `**Utlåtande: ${word}.**`,
    "",
    "Lazek tests this sha after Vera.",
  ].join("\n");
}

function comment(body: string, author = VERA_AUTHOR, app: string | null = VERA_APP): PullComment {
  return { id: 7, body, author, app };
}

test("Godkänd med risker from PanamaDonne through Cursor starts Lazek", () => {
  const body = verdict(SHA, "Godkänd med risker");
  assert.equal(shouldStartLazek(comment(body), SHA), true);
});

test("a plain Godkänd on this head starts Lazek", () => {
  const body = `## Vera\n\nUtlåtande: Godkänd på \`${SHA}\`\n`;
  assert.equal(shouldStartLazek(comment(body), SHA), true);
});

test("Ändringar krävs does not start Lazek when the comment says Godkänd later", () => {
  const body = `${verdict(SHA, "Ändringar krävs")}\nInte Godkänd.\n`;
  assert.equal(shouldStartLazek(comment(body), SHA), false);
});

test("a Risker utlåtande does not start Lazek when the body mentions Godkänd", () => {
  const body = `${verdict(SHA, "Risker")}\nInte Godkänd.\n`;
  assert.equal(shouldStartLazek(comment(body), SHA), false);
});

test("an approval of an older head does not start Lazek", () => {
  assert.equal(shouldStartLazek(comment(verdict(SHA, "Godkänd")), NEXT), false);
});

test("an approval that does not name this head does not start Lazek", () => {
  const body = "## Vera: granskning\n\n**Utlåtande: Godkänd med risker.**\n";
  assert.equal(shouldStartLazek(comment(body), SHA), false);
});

test("a mention of Vera does not start Lazek", () => {
  const body = `@cursor Please fix Vera's finding on ${SHA}`;
  assert.equal(shouldStartLazek(comment(body), SHA), false);
});

test("a heading that is not the opening does not start Lazek", () => {
  const body = `See ${SHA}.\n\n## Vera: granskning\n\n**Utlåtande: Godkänd.**\n`;
  assert.equal(shouldStartLazek(comment(body), SHA), false);
});

test("another author does not start Lazek", () => {
  assert.equal(shouldStartLazek(comment(verdict(SHA, "Godkänd"), "someone"), SHA), false);
});

test("a comment without the Cursor app does not start Lazek", () => {
  assert.equal(shouldStartLazek(comment(verdict(SHA, "Godkänd"), VERA_AUTHOR, null), SHA), false);
  assert.equal(shouldStartLazek(comment(verdict(SHA, "Godkänd"), VERA_AUTHOR, "github-actions"), SHA), false);
});

test("the routine payload names the pull request and not the comment text", () => {
  const body = lazekRoutinePayload({ repo: "PanamaDonne/radio-days", pr: 32, sha: SHA, commentId: 7 });
  assert.deepEqual(JSON.parse(body), {
    repo: "PanamaDonne/radio-days",
    pullRequest: 32,
    sha: SHA,
    commentId: 7,
  });
  assert.equal(body.includes("Godkänd"), false);
  assert.equal(body.includes("## Vera"), false);
});

test("the routine webhook must be https and carry no password", () => {
  assert.equal(routineWebhookUrl("https://example.com/lazek").href, "https://example.com/lazek");
  assert.throws(() => routineWebhookUrl("http://example.com/lazek"), {
    message: "Lazek routine is not configured",
  });
  assert.throws(() => routineWebhookUrl("https://user:secret@example.com/lazek"), {
    message: "Lazek routine is not configured",
  });
  assert.throws(() => routineWebhookUrl("not a url"), {
    message: "Lazek routine is not configured",
  });
});

test("the event comment keeps the author and the app", () => {
  const body = verdict(SHA, "Godkänd");
  const parsed = commentFromEvent({
    comment: {
      id: 7,
      body,
      user: { login: VERA_AUTHOR },
      performed_via_github_app: { slug: VERA_APP },
    },
  });
  assert.deepEqual(parsed, comment(body));
  const website = commentFromEvent({
    comment: {
      id: 8,
      body,
      user: { login: VERA_AUTHOR },
      performed_via_github_app: null,
    },
  });
  assert.equal(website.app, null);
});

test("a comment reviews the current same-repo head and skips drafts and forks", () => {
  const repo = "PanamaDonne/radio-days";
  assert.equal(reviewSha(repo, { sha: SHA, draft: false, headRepo: repo }), SHA);
  assert.equal(reviewSha(repo, { sha: SHA, draft: true, headRepo: repo }), undefined);
  assert.equal(reviewSha(repo, { sha: SHA, draft: false, headRepo: "other/radio-days" }), undefined);
  assert.equal(reviewSha(repo, { sha: SHA, draft: false, headRepo: null }), undefined);
});

test("the GitHub call reads the pull request head", () => {
  assert.deepEqual(pullRequestArgs("PanamaDonne/radio-days", 32), [
    "api",
    "repos/PanamaDonne/radio-days/pulls/32",
    "--jq",
    "{sha:.head.sha,draft:.draft,headRepo:.head.repo.full_name}",
  ]);
});
