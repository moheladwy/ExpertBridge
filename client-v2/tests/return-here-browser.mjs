// L7 / J19: action-specific sign-in (vote, apply, ask, reply, comment vote) keeps the page's
// validated query and fragment on both job aliases and both post aliases, changes only an
// intentional target fragment, and survives login, verification and onboarding exactly once.
import assert from "node:assert/strict";

export async function returnHereFlow(browser, site, origin, id) {
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const state = { verified: false, onboarded: false };
  const account = () => ({
    localId: "l7-user",
    email: "lina@example.invalid",
    emailVerified: state.verified,
    displayName: "Lina Fouad",
    providerUserInfo: [
      { providerId: "password", email: "lina@example.invalid" },
    ],
    lastLoginAt: "1797800000000",
    createdAt: "1797800000000",
  });
  const session = {
    idToken: "synthetic-local-session-l7",
    refreshToken: "local-placeholder-l7",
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
        const op = url.pathname.split(":").pop();
        if (op === "signInWithPassword")
          return reply({
            ...session,
            localId: "l7-user",
            email: body.email,
            registered: true,
          });
        if (op === "lookup") return reply({ users: [account()] });
        if (op === "update") return reply({ ...account(), ...session });
        if (op === "sendOobCode") return reply({ email: account().email });
      }
      if (url.hostname === "securetoken.googleapis.com")
        return reply({
          access_token: session.idToken,
          id_token: session.idToken,
          refresh_token: session.refreshToken,
          expires_in: "3600",
          token_type: "Bearer",
          user_id: "l7-user",
          project_id: "demo-expertbridge",
        });
      if (url.origin !== origin) return route.abort();
      const member =
        req.headers().authorization === "Bearer " + session.idToken;
      if (member && url.pathname === "/api/users")
        return reply({ id: "u-l7", email: account().email });
      if (member && url.pathname === "/api/profiles")
        return reply({
          id: "p-l7",
          email: account().email,
          isOnboarded: state.onboarded,
          isBanned: false,
        });
      if (member && url.pathname === "/api/tags")
        return reply(
          [
            "Woodworking",
            "Furniture",
            "Interiors",
            "Restoration",
            "Tiling",
          ].map((englishName, i) => ({
            tagId: "t" + i,
            englishName,
            arabicName: "",
            description: "",
          })),
        );
      if (member && url.pathname === "/api/profiles/onboard") {
        state.onboarded = true;
        return reply({ id: "p-l7", isOnboarded: true });
      }
      if (req.method() !== "GET") return reply({}, 404);
      // Public documents and checks come from the shared fixture API.
      const r = await fetch(origin + url.pathname + url.search);
      return route.fulfill({
        status: r.status,
        body: await r.text(),
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": site,
          "Access-Control-Allow-Credentials": "true",
        },
      });
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const returnOf = (href) => new URL(href, site).searchParams.get("returnTo");
    // Header sign-in already keeps the full address after hydration; wait for it so the
    // action links below are read from the hydrated page, not the server's path-only render.
    const hydrated = (target) =>
      page.waitForFunction(
        (want) =>
          [...document.querySelectorAll('header a[href^="/login"]')].some(
            (a) => a.getAttribute("href") === want,
          ),
        "/login?returnTo=" + encodeURIComponent(target),
      );
    const actionLinks = () =>
      page
        .locator('main a[href^="/login"]')
        .evaluateAll((links) =>
          links.map((a) => [
            a.getAttribute("aria-label") || a.textContent.trim(),
            a.getAttribute("href"),
          ]),
        );

    // Every action link on every alias, as the judge's links probe read them.
    for (const alias of ["/job/", "/jobs/", "/posts/", "/feed/"]) {
      const self = alias + id;
      const here = self + "?ref=mail#questions";
      await page.goto(site + here);
      await hydrated(here);
      const isJob = alias.includes("job");
      await page
        .getByRole("link", {
          name: isJob ? "Sign in to ask a question" : "Sign in to reply",
        })
        .waitFor();
      const links = await actionLinks();
      const by = (name) =>
        links.filter(([label]) => label.startsWith(name)).map(([, h]) => h);
      const votes = by("Sign in to vote").map(returnOf);
      assert.ok(votes.length >= 1, alias + " vote link");
      // The document's own vote keeps the query and the current fragment; comment votes
      // target their comment, with the query kept.
      assert.equal(votes.filter((v) => v === here).length, 1, alias + " vote");
      const commentVotePrefix = self + "?ref=mail#comment-";
      for (const v of votes.filter((v) => v !== here)) {
        assert.ok(
          v?.startsWith(commentVotePrefix),
          alias + " comment vote URL",
        );
        assert.match(
          v.slice(commentVotePrefix.length),
          /^[0-9a-f-]{36}$/,
          alias + " comment vote ID",
        );
      }
      if (isJob) {
        assert.deepEqual(by("Sign in to apply").map(returnOf), [here], alias);
        assert.deepEqual(
          by("Sign in to ask a question").map(returnOf),
          [self + "?ref=mail#questions"],
          alias,
        );
      } else {
        assert.ok(votes.length >= 2, alias + " comment vote links");
        assert.deepEqual(
          by("Sign in to reply").map(returnOf),
          [self + "?ref=mail#replies"],
          alias,
        );
      }
      // No action sign-in on the page drops the page's query.
      const actions = links.filter(([label]) => label.startsWith("Sign in to"));
      assert.ok(actions.length >= 3, alias + " action links");
      for (const [label, href] of actions)
        assert.match(returnOf(href) ?? "", /\?ref=mail#/, alias + " " + label);
    }

    const signIn = async () => {
      await page.getByLabel("Email address").fill(account().email);
      await page.getByLabel("Password").fill("local-only");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
    };
    const signOut = async () => {
      await page.goto(site + "/AboutUs");
      await page.getByRole("button", { name: "Sign out" }).first().click();
      await page.getByRole("link", { name: "Sign in" }).first().waitFor();
    };

    // Apply on the canonical job alias, through login, verification and onboarding.
    const applyAt = "/job/" + id + "?ref=mail#questions";
    await page.goto(site + applyAt);
    await hydrated(applyAt);
    await page.getByRole("link", { name: "Sign in to apply" }).click();
    await page.waitForURL(
      site + "/login?returnTo=" + encodeURIComponent(applyAt),
    );
    await signIn();
    await page.waitForURL(
      site + "/verify-email?returnTo=" + encodeURIComponent(applyAt),
    );
    state.verified = true;
    await page.getByRole("button", { name: "I’ve verified my email" }).click();
    await page.waitForURL(
      site + "/onboarding?returnTo=" + encodeURIComponent(applyAt),
    );
    for (const t of [
      "Woodworking",
      "Furniture",
      "Interiors",
      "Restoration",
      "Tiling",
    ])
      await page.getByRole("button", { name: t, exact: true }).click();
    await page.getByText("5 selected").waitFor();
    await page.getByRole("button", { name: "Open my feed" }).click();
    await page.waitForURL(site + applyAt);
    assert.equal(await page.evaluate(() => location.search), "?ref=mail");
    assert.equal(await page.evaluate(() => location.hash), "#questions");
    await page.getByRole("button", { name: "Apply for this job" }).waitFor();
    // Every auth step was replaced: Back leaves the destination, never into an auth step.
    await page.goBack();
    await page.waitForTimeout(300);
    assert.doesNotMatch(page.url(), /\/(login|verify-email|onboarding)/);
    // Consumed once: a later plain sign-in goes to the default destination.
    await signOut();
    await page.goto(site + "/login");
    await signIn();
    await page.waitForURL(site + "/home");
    await signOut();

    // Ask on the feed job alias: the intended #questions replaces the page's fragment.
    const askFrom = "/jobs/" + id + "?ref=mail#top";
    const askTo = "/jobs/" + id + "?ref=mail#questions";
    await page.goto(site + askFrom);
    await hydrated(askFrom);
    await page.getByRole("link", { name: "Sign in to ask a question" }).click();
    await signIn();
    await page.waitForURL(site + askTo);
    await page.getByLabel("Add a comment").waitFor();
    await signOut();

    // Reply on the feed post alias, and a comment vote on the canonical post alias.
    const replyFrom = "/feed/" + id + "?ref=mail#questions";
    await page.goto(site + replyFrom);
    await hydrated(replyFrom);
    await page.getByRole("link", { name: "Sign in to reply" }).click();
    await signIn();
    await page.waitForURL(site + "/feed/" + id + "?ref=mail#replies");
    await page.getByLabel("Your reply").waitFor();
    await signOut();
    const voteFrom = "/posts/" + id + "?ref=mail";
    await page.goto(site + voteFrom);
    await hydrated(voteFrom);
    const commentVote = page.locator('main a[href*="%23comment-"]').first();
    const commentTarget = returnOf(await commentVote.getAttribute("href"));
    assert.match(commentTarget, /^\/posts\/[0-9a-f-]{36}\?ref=mail#comment-/);
    await commentVote.click();
    await signIn();
    await page.waitForURL(site + commentTarget);
    await signOut();
    assert.deepEqual(errors, []);
    console.log(
      "PASS L7 action sign-in keeps query and fragment on both job and post aliases, through login, verification and onboarding, once",
    );
  } finally {
    await ctx.close();
  }
}
