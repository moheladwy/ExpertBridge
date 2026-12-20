import { test } from "node:test";
import assert from "node:assert/strict";
import { safeReturn, withReturn } from "../src/contracts/return-to";
import {
  validateSignup,
  providerNames,
  interestName,
} from "../src/contracts/account-form";
import { describeAuthError, AccountError } from "../src/browser/auth-errors";

test("returnTo accepts only normalized internal member routes", () => {
  assert.equal(safeReturn(null), "/home");
  assert.equal(
    safeReturn("/my-jobs/abc-123?tab=chat#m1"),
    "/my-jobs/abc-123?tab=chat#m1",
  );
  assert.equal(
    safeReturn("/posts/424dc474-4537-4064-95d8-798dc2c80575/"),
    "/posts/424dc474-4537-4064-95d8-798dc2c80575",
  );
  assert.equal(safeReturn("/AboutUs"), "/AboutUs");
  assert.equal(safeReturn("/search/u?query=oak"), "/search/u?query=oak");
  assert.equal(safeReturn("/job/abc/applications"), "/job/abc/applications");
  for (const hostile of [
    "https://evil.example/home",
    "//evil.example/home",
    "/\\evil.example",
    "/%2F%2Fevil.example",
    "javascript:alert(1)",
    "/login",
    "/signup?returnTo=/home",
    "/verify-email",
    "/home/../login",
    "/posts/a/b/c",
    "/admin",
    "/",
    "home",
    "/home\n",
    "/" + "a".repeat(700),
  ])
    assert.equal(safeReturn(hostile), "/home", hostile);
  assert.equal(safeReturn("/login", ""), "");
});

test("auth links carry only a validated non-default destination", () => {
  assert.equal(
    withReturn("/login", "/my-jobs/x1"),
    "/login?returnTo=%2Fmy-jobs%2Fx1",
  );
  assert.equal(withReturn("/login", "/home"), "/login");
  assert.equal(withReturn("/signup", "https://evil.example"), "/signup");
});

test("sign-up validation mirrors the API name and the legacy password rules", () => {
  const ok = {
    firstName: "Amr",
    lastName: "O'Neil-Salem",
    email: "amr@example.com",
    password: "Correct-horse-9",
    confirmPassword: "Correct-horse-9",
  };
  assert.deepEqual(validateSignup(ok), {});
  const bad = validateSignup({
    firstName: "عمرو",
    lastName: " ",
    email: "a..b@example",
    password: "short",
    confirmPassword: "other",
  });
  assert.deepEqual(Object.keys(bad).sort(), [
    "confirmPassword",
    "email",
    "firstName",
    "lastName",
    "password",
  ]);
  assert.match(
    validateSignup({
      ...ok,
      password: "alllowercase-123",
      confirmPassword: "alllowercase-123",
    }).password!,
    /uppercase/,
  );
  assert.match(
    validateSignup({
      ...ok,
      password: "NoSymbolHere123",
      confirmPassword: "NoSymbolHere123",
    }).password!,
    /symbol/,
  );
});

test("provider names omit values the API would reject", () => {
  assert.deepEqual(providerNames("Mohamed El Adwy"), {
    firstName: "Mohamed",
    lastName: "El Adwy",
  });
  assert.deepEqual(providerNames("محمد"), {});
  assert.deepEqual(providerNames(null), {});
});

test("interests follow the legacy lowercase tag contract", () => {
  assert.equal(interestName("  Wood   Working "), "wood working");
  assert.equal(interestName(""), undefined);
  assert.equal(interestName("x".repeat(65)), undefined);
});

test("auth errors are mapped to safe user-facing copy", () => {
  assert.equal(
    describeAuthError({ code: "auth/user-not-found" }),
    "Email or password is incorrect.",
  );
  assert.match(
    describeAuthError(new AccountError("account/conflict")),
    /set up your account/,
  );
  assert.match(describeAuthError(new Error("boom")), /Could not complete/);
});
