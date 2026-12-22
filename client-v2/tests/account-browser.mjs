// W2 account journeys with synthetic Firebase wire responses in an isolated browser context.
import assert from "node:assert/strict";
import { audit } from "./a11y.mjs";

export async function accountFlow(browser, site, origin, projectId) {
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const calls = [];
  const state = {
    verified: false,
    onboarded: false,
    provisioned: false,
    failLogin: false,
    onboardDown: true,
    // J22: the first verification mail fails; C26 must say so and offer a working resend.
    failMail: true,
  };
  const account = () => ({
    localId: "w2-user",
    email: "amr@example.invalid",
    emailVerified: state.verified,
    displayName: "Amr Salem",
    passwordHash: "UkVEQUNURUQ=",
    providerUserInfo: [
      { providerId: "password", email: "amr@example.invalid" },
    ],
    lastLoginAt: "1797800000000",
    createdAt: "1797800000000",
  });
  const session = {
    idToken: "synthetic-local-session",
    refreshToken: "local-placeholder",
    expiresIn: "3600",
  };
  try {
    await ctx.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin === site) return route.continue();
      const reply = (json, status = 200) =>
        route.fulfill({
          status,
          json,
          headers: {
            "Access-Control-Allow-Origin": site,
            "Access-Control-Allow-Credentials": "true",
          },
        });
      const body = req.postDataJSON?.() ?? null;
      if (url.hostname === "identitytoolkit.googleapis.com") {
        assert.equal(url.searchParams.get("key"), "demo-test-only");
        const op = url.pathname.split(":").pop();
        calls.push([
          "firebase",
          op,
          body?.requestType ?? null,
          body?.continueUrl ?? null,
        ]);
        if (op === "signUp")
          return reply({ ...session, localId: "w2-user", email: body.email });
        if (op === "signInWithPassword")
          return state.failLogin
            ? reply(
                { error: { code: 400, message: "INVALID_LOGIN_CREDENTIALS" } },
                400,
              )
            : reply({
                ...session,
                localId: "w2-user",
                email: body.email,
                registered: true,
              });
        if (op === "lookup") return reply({ users: [account()] });
        if (op === "update") return reply({ ...account(), ...session });
        if (op === "sendOobCode")
          return state.failMail
            ? reply(
                {
                  error: { code: 400, message: "TOO_MANY_ATTEMPTS_TRY_LATER" },
                },
                400,
              )
            : reply({ email: account().email });
      }
      if (url.hostname === "securetoken.googleapis.com")
        return reply({
          access_token: session.idToken,
          id_token: session.idToken,
          refresh_token: session.refreshToken,
          expires_in: "3600",
          token_type: "Bearer",
          user_id: "w2-user",
          project_id: "demo-expertbridge",
        });
      if (url.origin !== origin) return route.abort();
      calls.push([req.method(), url.pathname]);
      if (req.headers().authorization !== "Bearer " + session.idToken)
        return reply({}, 401);
      if (url.pathname === "/api/users" && req.method() === "PUT") {
        // Registration binds names; later identity reconciliation never sends names.
        assert.deepEqual(
          body,
          state.provisioned
            ? { email: "amr@example.invalid", providerId: "w2-user" }
            : {
                email: "amr@example.invalid",
                providerId: "w2-user",
                firstName: "Amr",
                lastName: "Salem",
              },
        );
        if (state.provisioned) state.reconciled = (state.reconciled ?? 0) + 1;
        state.provisioned = true;
        return reply({ id: "u1", email: body.email });
      }
      if (url.pathname === "/api/profiles")
        return state.provisioned
          ? reply({
              id: "p1",
              email: account().email,
              isOnboarded: state.onboarded,
              isBanned: false,
            })
          : reply({}, 419);
      if (url.pathname === "/api/tags")
        return reply(
          [
            "Woodworking",
            "Furniture",
            "Interiors",
            "Restoration",
            "Tiling",
            "Lighting",
          ].map((englishName, i) => ({
            tagId: "t" + i,
            englishName,
            arabicName: "",
            description: "",
          })),
        );
      if (url.pathname === "/api/profiles/onboard" && req.method() === "POST") {
        assert.deepEqual(body, {
          tags: [
            "woodworking",
            "furniture",
            "interiors",
            "restoration",
            "joinery",
          ],
        });
        if (state.onboardDown) return reply({}, 503);
        state.onboarded = true;
        return reply({ id: "p1", isOnboarded: true });
      }
      return reply({}, 404);
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const status = () =>
      page.locator('[role="status"]:not(:empty), [role="alert"]:not(:empty)');

    // C25: validation before any network work, then registration with names and a verification link.
    await page.goto(
      site + "/signup?returnTo=" + encodeURIComponent("/my-jobs/" + projectId),
    );
    await page.getByRole("button", { name: "Create account" }).waitFor();
    await page.getByRole("button", { name: "Create account" }).click();
    for (const text of [
      "Enter your first name.",
      "Enter your last name.",
      "Enter your email address.",
      "Use at least 12 characters.",
    ])
      await page.getByText(text).waitFor();
    assert.equal(
      calls.length,
      0,
      "Invalid sign-up must not reach Firebase or the API",
    );
    await audit(page);
    await page.getByLabel("First name").fill("Amr");
    await page.getByLabel("Last name").fill("Salem");
    await page.getByLabel("Email address").fill("amr@example.invalid");
    await page.getByLabel("Create password").fill("Correct-horse-9");
    await page.getByLabel("Confirm password").fill("Correct-horse-8");
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByText("Passwords do not match.").waitFor();
    await page.getByLabel("Confirm password").fill("Correct-horse-9");
    await page.getByRole("button", { name: "Create account" }).click();

    // C26: the returnTo survives the verification step; resend uses an action link back to this site.
    await page.waitForURL(
      site +
        "/verify-email?returnTo=" +
        encodeURIComponent("/my-jobs/" + projectId),
    );
    await page.getByText("amr@example.invalid").waitFor();
    await page.waitForFunction(() => true);
    await page.waitForTimeout(300);
    assert.ok(state.provisioned, "Sign-up must bind the profile with names");
    const verifyLinks = () => calls.filter((c) => c[2] === "VERIFY_EMAIL");
    assert.equal(verifyLinks().length, 1);
    assert.equal(verifyLinks()[0][3], site + "/verify-email");
    await page.getByText(/We could not send a verification link to/).waitFor();
    assert.equal(
      await page.getByText(/We sent a verification link/).count(),
      0,
      "C26 must not claim a send that failed",
    );
    state.failMail = false;
    await page
      .getByRole("button", { name: "Resend verification email" })
      .click();
    await page.getByText("We sent a new verification email.").waitFor();
    await page.getByText(/We sent a verification link to/).waitFor();
    assert.equal(verifyLinks().length, 2);
    await audit(page);
    await page.getByRole("button", { name: "I’ve verified my email" }).click();
    await page.getByText(/If your email is verified/).waitFor();
    assert.equal(
      new URL(page.url()).pathname,
      "/verify-email",
      "Unverified identity must stay on C26",
    );

    // C27: verified but not onboarded, at least five interests, custom topic, then the original destination.
    state.verified = true;
    await page.getByRole("button", { name: "I’ve verified my email" }).click();
    await page.waitForURL(/\/onboarding\?returnTo=/);
    await page.getByRole("button", { name: "Furniture" }).waitFor();
    for (const t of ["Woodworking", "Furniture", "Interiors", "Restoration"])
      await page.getByRole("button", { name: t, exact: true }).click();
    await page.getByText("4 selected").waitFor();
    await page.getByRole("button", { name: "Open my feed" }).click();
    await page.getByText("Pick at least 5 topics. 1 more to go.").waitFor();
    assert.ok(!calls.some((c) => c[1] === "/api/profiles/onboard"));
    await page.getByLabel("Add an interest").fill("  Joinery ");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByText("5 selected").waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "Joinery" })
        .getAttribute("aria-pressed"),
      "true",
    );
    await audit(page);
    await page.getByRole("button", { name: "Open my feed" }).click();
    await page
      .getByText("We could not reach ExpertBridge. Try again.")
      .waitFor();
    assert.match(
      page.url(),
      /\/onboarding\?returnTo=/,
      "A failed save must stay on C27",
    );
    // Refresh keeps the incomplete account on C27 without an auth loop.
    await page.reload();
    await page.getByRole("button", { name: "Furniture" }).waitFor();
    assert.match(page.url(), /\/onboarding\?returnTo=/);
    for (const t of ["Woodworking", "Furniture", "Interiors", "Restoration"])
      await page.getByRole("button", { name: t, exact: true }).click();
    await page.getByLabel("Add an interest").fill("Joinery");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    state.onboardDown = false;
    await page.getByRole("button", { name: "Open my feed" }).click();
    await page.waitForURL(site + "/my-jobs/" + projectId);
    // One reconciliation per page load once verified (this flow reloads C27 once).
    assert.equal(
      state.reconciled,
      2,
      "Verified identity is reconciled once per page load",
    );
    console.log(
      "PASS sign-up validation, profile binding, verification, onboarding and returnTo",
    );

    // C24: header sign-out, safe errors, password reset copy and hostile returnTo.
    await page.goto(site + "/AboutUs");
    await page.getByRole("button", { name: "Sign out" }).first().click();
    await page.getByRole("link", { name: "Sign in" }).first().waitFor();
    await page.goto(
      site +
        "/login?returnTo=" +
        encodeURIComponent("https://evil.example/home"),
    );
    // Controls stay disabled until the browser session restore settles (slower on CI runners).
    await page
      .getByRole("button", { name: "Sign in", exact: true, disabled: false })
      .waitFor({ timeout: 30000 });
    await audit(page);
    await page.getByRole("button", { name: "Forgot password?" }).click();
    await page.getByText(/Enter your email address first/).waitFor();
    await page.getByLabel("Email address").fill("amr@example.invalid");
    await page.getByRole("button", { name: "Forgot password?" }).click();
    await page.getByText(/If an account uses that email/).waitFor();
    assert.ok(calls.some((c) => c[2] === "PASSWORD_RESET"));
    state.failLogin = true;
    await page.getByLabel("Password").fill("wrong-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByText("Email or password is incorrect.").waitFor();
    state.failLogin = false;
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(site + "/home");
    assert.equal(new URL(page.url()).host, new URL(site).host);
    console.log(
      "PASS sign-in errors, password reset, hostile returnTo and sign-out",
    );
    assert.deepEqual(errors, []);
    void status;
  } finally {
    await ctx.close();
  }
}
