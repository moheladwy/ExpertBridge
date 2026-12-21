// J30: notification destinations accept only known comment forms with valid ids.
import { test } from "node:test";
import assert from "node:assert/strict";
import { noticeHref } from "../src/browser/inbox";

const post = "424dc474-4537-4064-95d8-798dc2c80575";
const job = "424dc474-4537-4064-95d8-798dc2c80576";
const comment = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";

test("rooted and relative comment links resolve to the canonical thread anchor", () => {
  for (const [input, expected] of [
    // NotificationFacade comment, reply and reply-to-reply notices (rooted).
    [`/posts/${post}/#comment-${comment}`, `/posts/${post}#comment-${comment}`],
    [
      `/jobPostings/${job}/#comment-${comment}`,
      `/job/${job}#comment-${comment}`,
    ],
    // Comment vote notices are relative (NotificationFacade.cs:128-129).
    [`posts/${post}/#comment-${comment}`, `/posts/${post}#comment-${comment}`],
    [
      `jobPostings/${job}/#comment-${comment}`,
      `/job/${job}#comment-${comment}`,
    ],
    [`posts/${post}#comment-${comment}`, `/posts/${post}#comment-${comment}`],
  ])
    assert.equal(noticeHref(input), expected, input);
});

test("other rooted targets keep working", () => {
  for (const target of [
    `/posts/${post}`,
    `/job/${job}`,
    `/jobs/${job}`,
    `/job/${job}/applications`,
    `/my-jobs/${job}`,
    "/offers?tab=received",
    "/offers",
    "/profile",
  ])
    assert.equal(noticeHref(target), target, target);
});

test("arbitrary relative, external and malformed targets are rejected", () => {
  for (const bad of [
    "home",
    "profile",
    `my-jobs/${job}`,
    `posts/${post}`,
    "../admin",
    "./posts/x",
    `posts/not-a-guid/#comment-${comment}`,
    `posts/${post}/#comment-not-a-guid`,
    `/posts/${post}/#comment-${comment}x`,
    `/jobPostings/${job}/#comment-`,
    `/jobPostings/${job}`,
    `/comments/${post}/#comment-${comment}`,
    `https://evil.example/posts/${post}/#comment-${comment}`,
    `//evil.example/posts/${post}`,
    "javascript:alert(1)",
    "",
    undefined,
  ])
    assert.equal(noticeHref(bad), null, String(bad));
});
