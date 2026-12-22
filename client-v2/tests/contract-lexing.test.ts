import assert from "node:assert/strict";
import test from "node:test";
import { isAsciiDecimal } from "../src/contracts/decimal";
import { entityId } from "../src/contracts/entity";
import { readMoney } from "../src/contracts/money";
import { readJobFilters } from "../src/contracts/profile";
import { privateRoute, safeReturn } from "../src/contracts/return-to";

test("sign-out replaces only member routes, including the original segment boundaries", () => {
  for (const [path, expected] of [
    ["/profile", true],
    ["/profile/name", false],
    ["/Profile", false],
    ["/my-jobs", true],
    ["/my-jobs/", false],
    ["/my-jobs/x", true],
    ["/my-jobs/x/y", false],
    ["/my-jobs/x\ny", true],
    ["/posts/create", true],
    ["/posts/x/edit", true],
    ["/posts//edit", false],
    ["/job/x/applications", true],
    ["/job/x/applications/", false],
    ["/job-postings/", false],
    ["/job-postings//", true],
    ["/job-postings/one/two", true],
    ["/job-postings/x\u2028y", false],
    ["/login", false],
  ] as const)
    assert.equal(privateRoute(path), expected, JSON.stringify(path));
});

test("entity IDs require exactly the five ASCII hex groups", () => {
  const id = "ABcd0123-abcd-0000-FFFF-1234567890ab";
  assert.equal(entityId(id), true);
  for (const invalid of [
    null,
    "",
    id.slice(1),
    id + "\n",
    id.replace("AB", "ＡＢ"),
    id.replace("-", "_"),
  ]) {
    assert.equal(entityId(invalid), false);
  }
});

test("money accepts only ASCII digits, standard grouping and two cent digits", () => {
  const bounds = { min: 0, max: 1_000_000 };
  const value = (s: string) => {
    const r = readMoney(s, bounds);
    return r.ok ? r.value : null;
  };
  assert.equal(value(" $1,234.5 "), 1234.5);
  assert.equal(value("0"), 0);
  for (const invalid of [
    " $0,1\uFEFF2.3 4 ",
    "9".repeat(400),
    "",
    ".5",
    "5.",
    "5.000",
    "1..2",
    "1e2",
    "+1",
    "１",
    "١٢",
  ]) {
    assert.equal(value(invalid), null, JSON.stringify(invalid));
  }
});

test("search budgets preserve the original digits and bound the whole part", () => {
  assert.equal(isAsciiDecimal("1.2\n", 7), false);
  assert.equal(isAsciiDecimal("0000001.20", 7), true);
  const params = new URLSearchParams({
    minBudget: " 0000001.20 ",
    maxBudget: "00000001",
  });
  const { minBudget, maxBudget } = readJobFilters(params);
  assert.equal(minBudget, "0000001.20");
  assert.equal(maxBudget, "");
  for (const invalid of [".5", "1.", "1.123", "$1", "1,000", "١"]) {
    params.set("minBudget", invalid);
    assert.equal(readJobFilters(params).minBudget, "");
  }
});

test("return targets enforce ASCII segments after URL normalization", () => {
  const segment = "a".repeat(80);
  assert.equal(
    safeReturn(`/job/${segment}/applications/?q=two%20words#here`),
    `/job/${segment}/applications?q=two%20words#here`,
  );
  assert.equal(safeReturn("/my-jobs/_a-Z09"), "/my-jobs/_a-Z09");
  assert.equal(safeReturn("/posts/discard/../keep"), "/posts/keep");
  assert.equal(safeReturn("/AboutUs/"), "/AboutUs");
  for (const invalid of [
    "/AboutUs/x",
    `/posts/${segment}/_a-Z09`,
    "/posts/a/b/c",
    "/posts//x",
    `/posts/${segment}a`,
    "/posts/caf%C3%A9",
    "/posts/a%2Fb",
    "/posts/a\nb",
    "/posts\\a",
  ]) {
    assert.equal(safeReturn(invalid, "rejected"), "rejected");
  }
});
