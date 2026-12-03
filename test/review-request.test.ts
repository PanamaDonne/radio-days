import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  REVIEW_REQUEST_CAP,
  commentListArgs,
  commentPostArgs,
  pendingReviewRoles,
  requestMissingReviews,
  reviewRequestBody,
} from "../scripts/review-request.ts";

const SHA = "a".repeat(40);
const NEXT = "b".repeat(40);

function verdict(role: "Vera" | "Lazek", sha: string): string {
  return `## ${role}\n\nUtlåtande: Godkänd på \`${sha}\`\n`;
}

test("a head with no verdict requests Vera and Lazek", () => {
  assert.deepEqual(pendingReviewRoles([], SHA), ["vera", "lazek"]);
});

test("a verdict on this head is not requested again", () => {
  assert.deepEqual(pendingReviewRoles([verdict("Vera", SHA), verdict("Lazek", SHA)], SHA), []);
});

test("a verdict on an older head does not cover the new head", () => {
  assert.deepEqual(pendingReviewRoles([verdict("Vera", SHA), verdict("Lazek", SHA)], NEXT), [
    "vera",
    "lazek",
  ]);
});

test("an open request for this head is not repeated", () => {
  const comments = [reviewRequestBody("vera", SHA, 27), reviewRequestBody("lazek", SHA, 27)];
  assert.deepEqual(pendingReviewRoles(comments, SHA), []);
});

test("a request for one role does not cover the other", () => {
  assert.deepEqual(pendingReviewRoles([reviewRequestBody("lazek", SHA, 27)], SHA), ["vera"]);
});

test("a mention of Vera without a verdict still needs a review", () => {
  const mention = `@cursor Please fix Vera's finding on ${SHA}`;
  assert.deepEqual(pendingReviewRoles([mention], SHA), ["vera", "lazek"]);
});

test("three requests is the cap for later heads", () => {
  const comments = ["c", "d", "e"].map((name, index) =>
    reviewRequestBody("vera", name.repeat(40), index + 1),
  );
  assert.equal(comments.length, REVIEW_REQUEST_CAP);
  assert.deepEqual(pendingReviewRoles(comments, NEXT), ["lazek"]);
});

test("the request names the head and forbids a push", () => {
  const body = reviewRequestBody("vera", SHA, 27);
  assert.match(body, /^@cursor /);
  assert.match(body, new RegExp(SHA));
  assert.match(body, /#27/);
  assert.match(body, /Do not commit, push, merge/);
  assert.match(body, /<!-- radio-days-request vera a{40} -->/);
});

test("requestMissingReviews posts only the roles that are still open", () => {
  const posted: string[] = [];
  requestMissingReviews({
    comments: [verdict("Vera", SHA)],
    sha: SHA,
    pr: 27,
    post: (body) => {
      posted.push(body);
    },
  });
  assert.equal(posted.length, 1);
  assert.match(posted[0] ?? "", /You are Lazek/);
});

test("the GitHub calls read comments and post a comment", () => {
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
