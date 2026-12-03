import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  REVIEW_REQUEST_CAP,
  commentListArgs,
  commentPostArgs,
  pendingReviewRoles,
  pullRequestArgs,
  requestMissingReviews,
  reviewRequestBody,
  reviewSha,
  reviewTrigger,
  type ReviewTrigger,
} from "../scripts/review-request.ts";

const SHA = "a".repeat(40);
const NEXT = "b".repeat(40);
const HEAD: ReviewTrigger = { kind: "head" };

function comment(body: string): ReviewTrigger {
  return { kind: "comment", body };
}

function veraVerdict(sha: string, verdict: string): string {
  return [
    `## Vera: granskning av \`${sha}\``,
    "",
    `**Utlåtande: ${verdict}.**`,
    "",
    "Lazek tests this sha after Vera.",
  ].join("\n");
}

test("a new head requests only Vera", () => {
  assert.deepEqual(pendingReviewRoles([], SHA, HEAD), ["vera"]);
});

test("a new head does not request Lazek when Vera has already approved it", () => {
  const approval = veraVerdict(SHA, "Godkänd med risker");
  assert.deepEqual(pendingReviewRoles([approval], SHA, HEAD), []);
});

test("a verdict on an older head does not cover the new head", () => {
  assert.deepEqual(pendingReviewRoles([veraVerdict(SHA, "Godkänd")], NEXT, HEAD), ["vera"]);
});

test("an open Vera request for this head is not repeated", () => {
  assert.deepEqual(pendingReviewRoles([reviewRequestBody("vera", SHA, 27)], SHA, HEAD), []);
});

test("a Lazek request does not cover Vera", () => {
  assert.deepEqual(pendingReviewRoles([reviewRequestBody("lazek", SHA, 27)], SHA, HEAD), ["vera"]);
});

test("a mention of Vera is not a verdict and does not start Lazek", () => {
  const mention = `@cursor Please fix Vera's finding on ${SHA}`;
  assert.deepEqual(pendingReviewRoles([mention], SHA, HEAD), ["vera"]);
  assert.deepEqual(pendingReviewRoles([mention], SHA, comment(mention)), []);
});

test("a random comment does not request Vera or Lazek", () => {
  assert.deepEqual(pendingReviewRoles([], SHA, comment("hello")), []);
});

test("three requests is the cap for each role", () => {
  const veraRequests = ["c", "d", "e"].map((name, index) =>
    reviewRequestBody("vera", name.repeat(40), index + 1),
  );
  assert.equal(veraRequests.length, REVIEW_REQUEST_CAP);
  assert.deepEqual(pendingReviewRoles(veraRequests, NEXT, HEAD), []);
  const approval = veraVerdict(NEXT, "Godkänd");
  assert.deepEqual(pendingReviewRoles([...veraRequests, approval], NEXT, comment(approval)), [
    "lazek",
  ]);
  const lazekRequests = ["c", "d", "e"].map((name, index) =>
    reviewRequestBody("lazek", name.repeat(40), index + 1),
  );
  assert.deepEqual(pendingReviewRoles([...lazekRequests, approval], NEXT, comment(approval)), []);
});

test("the request names the head and forbids a push", () => {
  const body = reviewRequestBody("vera", SHA, 27);
  assert.match(body, /^@cursor /);
  assert.match(body, new RegExp(SHA));
  assert.match(body, /#27/);
  assert.match(body, /Do not commit, push, merge/);
  assert.match(body, /<!-- radio-days-request vera a{40} -->/);
});

test("requestMissingReviews on a new head posts Vera only", () => {
  const posted: string[] = [];
  requestMissingReviews({
    comments: [],
    sha: SHA,
    pr: 27,
    trigger: HEAD,
    post: (body) => {
      posted.push(body);
    },
  });
  assert.equal(posted.length, 1);
  assert.match(posted[0] ?? "", /You are Vera/);
  assert.doesNotMatch(posted[0] ?? "", /You are Lazek/);
});

test("Godkänd med risker on the current head posts Lazek", () => {
  const approval = veraVerdict(SHA, "Godkänd med risker");
  const posted: string[] = [];
  requestMissingReviews({
    comments: [veraVerdict(NEXT, "Ändringar krävs"), approval],
    sha: SHA,
    pr: 27,
    trigger: comment(approval),
    post: (body) => {
      posted.push(body);
    },
  });
  assert.equal(posted.length, 1);
  assert.match(posted[0] ?? "", /You are Lazek/);
  assert.match(posted[0] ?? "", /Vera has approved that SHA/);
  assert.match(posted[0] ?? "", /<!-- radio-days-request lazek a{40} -->/);
});

test("a plain Vera approval on this head requests Lazek", () => {
  const body = `## Vera\n\nUtlåtande: Godkänd på \`${SHA}\`\n`;
  assert.deepEqual(pendingReviewRoles([body], SHA, comment(body)), ["lazek"]);
});

test("Ändringar krävs does not request Lazek even if the comment says Godkänd later", () => {
  const body = `${veraVerdict(SHA, "Ändringar krävs")}\nInte Godkänd.\n`;
  assert.deepEqual(pendingReviewRoles([body], SHA, comment(body)), []);
});

test("a Risker utlåtande does not request Lazek when the body mentions Godkänd", () => {
  const body = `${veraVerdict(SHA, "Risker")}\nInte Godkänd.\n`;
  assert.deepEqual(pendingReviewRoles([body], SHA, comment(body)), []);
});

test("an approval that does not name this head does not request Lazek", () => {
  const body = "## Vera: granskning\n\n**Utlåtande: Godkänd med risker.**\n";
  assert.deepEqual(pendingReviewRoles([body], SHA, comment(body)), []);
});

test("an approval of an older head does not request Lazek", () => {
  const older = veraVerdict(SHA, "Godkänd");
  assert.deepEqual(
    pendingReviewRoles([older, veraVerdict(NEXT, "Ändringar krävs")], NEXT, comment(older)),
    [],
  );
});

test("the bot request comment does not request Lazek", () => {
  const request = reviewRequestBody("vera", SHA, 27);
  assert.deepEqual(pendingReviewRoles([request], SHA, comment(request)), []);
});

test("a Vera heading that is not the opening does not request Lazek", () => {
  const body = `See the note about ${SHA}.\n\n## Vera: granskning\n\n**Utlåtande: Godkänd.**\n`;
  assert.deepEqual(pendingReviewRoles([body], SHA, comment(body)), []);
});

test("a heading that only starts with Vera does not request Lazek", () => {
  const body = `## Veronica\n\nUtlåtande: Godkänd\n${SHA}\n`;
  assert.deepEqual(pendingReviewRoles([body], SHA, comment(body)), []);
});

test("a later mention does not request Lazek when an approval is already posted", () => {
  const approval = veraVerdict(SHA, "Godkänd");
  const mention = `@cursor thanks Vera, sha ${SHA}`;
  assert.deepEqual(pendingReviewRoles([approval, mention], SHA, comment(mention)), []);
});

test("Lazek is not requested twice for the same head", () => {
  const approval = veraVerdict(SHA, "Godkänd med risker");
  const comments = [approval, reviewRequestBody("lazek", SHA, 27)];
  assert.deepEqual(pendingReviewRoles(comments, SHA, comment(approval)), []);
});

test("Lazek's own verdict does not request another Lazek run", () => {
  const approval = veraVerdict(SHA, "Godkänd");
  const done = `## Lazek QA:\n\nUtlåtande: Godkänd på \`${SHA}\`\n`;
  assert.deepEqual(pendingReviewRoles([done], SHA, comment(done)), []);
  assert.deepEqual(pendingReviewRoles([approval, done], SHA, comment(approval)), []);
});

test("a comment event reads that comment and a head event ignores it", () => {
  assert.deepEqual(reviewTrigger("pull_request", { comment: { body: "nope" } }), HEAD);
  assert.deepEqual(reviewTrigger("issue_comment", { comment: { body: "hello" } }), comment("hello"));
  assert.throws(() => reviewTrigger("issue_comment", {}), {
    message: "Review request is not configured",
  });
  assert.throws(() => reviewTrigger("push", {}), {
    message: "Review request is not configured",
  });
});

test("a comment reviews the current same-repo head and skips drafts and forks", () => {
  const repo = "PanamaDonne/radio-days";
  assert.equal(reviewSha(repo, { sha: SHA, draft: false, headRepo: repo }), SHA);
  assert.equal(reviewSha(repo, { sha: SHA, draft: true, headRepo: repo }), undefined);
  assert.equal(reviewSha(repo, { sha: SHA, draft: false, headRepo: "other/radio-days" }), undefined);
  assert.equal(reviewSha(repo, { sha: SHA, draft: false, headRepo: null }), undefined);
  assert.throws(() => reviewSha(repo, { draft: false, headRepo: repo }), {
    message: "GitHub request failed",
  });
});

test("the GitHub calls read the pull request, read comments, and post a comment", () => {
  assert.deepEqual(pullRequestArgs("PanamaDonne/radio-days", 27), [
    "api",
    "repos/PanamaDonne/radio-days/pulls/27",
    "--jq",
    "{sha:.head.sha,draft:.draft,headRepo:.head.repo.full_name}",
  ]);
  assert.deepEqual(commentListArgs("PanamaDonne/radio-days", 27).slice(0, 3), [
    "api",
    "--paginate",
    "repos/PanamaDonne/radio-days/issues/27/comments",
  ]);
  assert.deepEqual(commentPostArgs("PanamaDonne/radio-days", 27).slice(0, 4), [
    "api",
    "--method",
    "POST",
    "repos/PanamaDonne/radio-days/issues/27/comments",
  ]);
});

test("the workflow runs the same request on a new pull request commit", () => {
  const workflow = readFileSync(new URL("../.github/workflows/review.yml", import.meta.url), "utf8");
  assert.match(workflow, /synchronize/);
  assert.match(workflow, /scripts\/review-request\.ts/);
  assert.match(workflow, /head\.repo\.full_name/);
});
