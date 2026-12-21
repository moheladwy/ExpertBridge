// J19: the route ledger, legacy case-insensitive links and returnTo continuity.
import { test } from "node:test";
import assert from "node:assert/strict";

const id = "424dc474-4537-4064-95d8-798dc2c80575";

test("legacy mixed-case links canonicalize every literal segment and keep IDs (J19)", async () => {
  const { canonicalPath } = await import("../src/contracts/return-to");
  for (const [legacy, canonical] of [
    ["/HOME", "/home"],
    ["/Jobs", "/jobs"],
    ["/posts/Create", "/posts/create"],
    ["/SEARCH/u", "/search/u"],
    ["/Search/P", "/search/p"],
    ["/aboutus", "/AboutUs"],
    ["/My-Jobs/AbC-123", "/my-jobs/AbC-123"],
    [`/POSTS/${id.toUpperCase()}/EDIT`, `/posts/${id.toUpperCase()}/edit`],
    ["/Job/X1/Applications", "/job/X1/applications"],
    ["/Job-Postings/Create", "/job-postings/create"],
    ["/Profile/Mixed_Case", "/profile/Mixed_Case"],
    ["/Notifications/", "/notifications"],
  ])
    assert.equal(canonicalPath(legacy), canonical, legacy);
  for (const unchanged of [
    "/",
    "/home",
    `/posts/${id}`,
    "/profile/Mixed_Case",
    "/unknown",
    "/posts/a/b/c",
    "/health",
  ])
    assert.equal(canonicalPath(unchanged), null, unchanged);
});

test("the proxy redirects legacy spellings once, keeping the query (J19)", async () => {
  const { proxy, config } = await import("../src/proxy");
  const { NextRequest } = await import("next/server");
  const go = (path: string) =>
    proxy(new NextRequest(new URL(path, "https://site.example.invalid")));
  const moved = await go("/SEARCH/u?query=test");
  assert.equal(moved.status, 307);
  assert.equal(
    moved.headers.get("location"),
    "https://site.example.invalid/search/u?query=test",
  );
  assert.equal(
    (await go("/My-Jobs/AbC-1?tab=chat")).headers.get("location"),
    "https://site.example.invalid/my-jobs/AbC-1?tab=chat",
  );
  assert.equal((await go("/home")).headers.get("location"), null);
  assert.equal((await go("/unknown")).headers.get("location"), null);
  const [matcher] = config.matcher;
  const pattern = new RegExp(
    "^" + matcher.replace("/((?!", "/(?!").replace(").*)", ").*") + "$",
  );
  for (const path of ["/HOME", "/posts/Create", "/search/u"])
    assert.ok(pattern.test(path), path);
  for (const path of [
    "/_next/static/x.js",
    "/span/theme-boot.js",
    "/favicon.ico",
  ])
    assert.ok(!pattern.test(path), path);
});

test("returnTo accepts only ledger routes, canonicalized, with safe query and fragment (J19)", async () => {
  const { safeReturn, withReturn } = await import("../src/contracts/return-to");
  assert.equal(
    safeReturn("/My-Jobs/AbC?tab=chat#message-9"),
    "/my-jobs/AbC?tab=chat#message-9",
  );
  assert.equal(
    safeReturn("/SEARCH/u?query=oak%20table"),
    "/search/u?query=oak%20table",
  );
  assert.equal(
    safeReturn(`/posts/${id}#comment-${id}`),
    `/posts/${id}#comment-${id}`,
  );
  for (const rejected of [
    "/posts/x/unknown",
    "/jobs/a/b",
    "/LOGIN",
    "/Verify-Email",
    "/signup",
    "https://evil.example/home",
    "//evil.example",
    "/%2F%2Fevil.example",
    "/home\t",
  ])
    assert.equal(safeReturn(rejected, "rejected"), "rejected", rejected);
  assert.equal(
    withReturn("/login", "/Offers?tab=sent#latest"),
    "/login?returnTo=%2Foffers%3Ftab%3Dsent%23latest",
  );
});

test("an incomplete account keeps the original destination through every step (J19)", async () => {
  const { destination } = await import("../src/features/account/redirect");
  const { gateTarget } = await import("../src/features/member-gate");
  const target = "/my-jobs/AbC?tab=chat#message-9";
  const start = gateTarget("guest", target)!;
  assert.equal(start, "/login?returnTo=" + encodeURIComponent(target));
  const carried = decodeURIComponent(start.split("returnTo=")[1]);
  const verify = destination({ kind: "verify", email: "x" }, "signin", carried);
  assert.equal(verify, "/verify-email?returnTo=" + encodeURIComponent(target));
  const session = { key: "k", uid: "u" } as never;
  const onboarding = {
    kind: "onboarding",
    session,
    profileId: "p",
    origin: "o",
  } as const;
  assert.equal(
    destination(onboarding, "verify", carried),
    "/onboarding?returnTo=" + encodeURIComponent(target),
  );
  // A guest who lands on onboarding signs in and still returns to the original page.
  assert.equal(
    destination({ kind: "guest" }, "onboarding", carried),
    "/login?returnTo=" + encodeURIComponent(target),
  );
  const ready = {
    kind: "ready",
    session,
    profileId: "p",
    origin: "o",
    projects: {},
  } as never;
  assert.equal(destination(ready, "onboarding", carried), target);
  assert.equal(destination(ready, "signin", "https://evil.example"), "/home");
});
