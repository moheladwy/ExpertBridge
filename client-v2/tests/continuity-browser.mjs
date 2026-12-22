// J4, J16, J19: viewer isolation, work continuity and route continuity in the production build,
// with two synthetic Firebase accounts in one isolated browser context (two tabs share storage).
import assert from "node:assert/strict";
import { expert } from "./profiles-browser.mjs";

export async function continuityFlow(browser, site, origin, postId) {
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const accounts = {
    a: { localId: "w7-alice", email: "alice@example.invalid", name: "Alice" },
    b: { localId: "w7-bob", email: "bob@example.invalid", name: "Bob" },
  };
  let signIns = 0;
  const tokens = new Map();
  const user = (who, token) => ({
    localId: accounts[who].localId,
    email: accounts[who].email,
    emailVerified: true,
    lastLoginAt: String(tokens.get(token)?.at ?? 1797800000000),
    createdAt: "1797800000000",
  });
  const calls = [];
  const held = [];
  try {
    await ctx.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin === site) return route.continue();
      const reply = (json, status = 200) =>
        route.fulfill({
          status,
          json,
          headers: { "Access-Control-Allow-Origin": site },
        });
      const body = req.postDataJSON?.() ?? null;
      if (url.hostname === "identitytoolkit.googleapis.com") {
        const op = url.pathname.split(":").pop();
        if (op === "signInWithPassword") {
          const who = Object.keys(accounts).find(
            (k) => accounts[k].email === body.email,
          );
          // Every sign-in is fresh: a new token and a new last-sign-in time.
          const token = `synthetic-local-session-${who}-${++signIns}`;
          tokens.set(token, { who, at: 1797800000000 + signIns * 1000 });
          return reply({
            ...user(who, token),
            idToken: token,
            refreshToken: "local-placeholder-" + token,
            expiresIn: "3600",
            registered: true,
          });
        }
        if (op === "lookup") {
          const known = tokens.get(body.idToken);
          return known
            ? reply({ users: [user(known.who, body.idToken)] })
            : reply({ error: { code: 400, message: "INVALID_ID_TOKEN" } }, 400);
        }
      }
      if (url.origin !== origin) return route.abort();
      const bearer = (req.headers().authorization ?? "").replace("Bearer ", "");
      const who = tokens.get(bearer)?.who ?? null;
      calls.push({ m: req.method(), path: url.pathname, who });
      if (url.pathname.startsWith(`/api/profiles/${expert}/`))
        return reply({
          data: [],
          pagination: { currentPage: 1, pageSize: 10, totalItems: 0 },
        });
      if (url.pathname === `/api/posts/${postId}/comments`) return reply([]);
      // The viewer's own read of the post (J13) gets the fixture API's public record.
      if (url.pathname === `/api/posts/${postId}` && req.method() === "GET") {
        const r = await fetch(origin + url.pathname);
        return reply(await r.json(), r.status);
      }
      if (!who) return reply({}, 401);
      if (url.pathname === "/api/users") return reply({ id: "u" });
      if (url.pathname === "/api/profiles" && req.method() === "GET")
        return reply({
          id: "p-" + who,
          email: accounts[who].email,
          firstName: accounts[who].name,
          lastName: "Tester",
          isOnboarded: true,
          isBanned: false,
        });
      if (url.pathname === "/api/jobs/offers" && req.method() === "POST")
        return new Promise((release) => held.push({ route, release }));
      return reply({}, 404);
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const signIn = async (tab, who) => {
      await tab.getByLabel("Email address").fill(accounts[who].email);
      await tab.getByLabel("Password").fill("local-only");
      await tab.getByRole("button", { name: "Sign in", exact: true }).click();
    };
    const profileReads = () =>
      calls.filter((c) => c.m === "GET" && c.path === "/api/profiles").length;

    // J19: legacy spellings of any known route redirect once, IDs and query unchanged.
    for (const [legacy, canonical] of [
      ["/HOME", "/home"],
      ["/Jobs", "/jobs"],
      ["/posts/Create", "/posts/create"],
      ["/SEARCH/u?query=test", "/search/u?query=test"],
      [`/Posts/${postId}`, `/posts/${postId}`],
    ]) {
      const r = await fetch(site + legacy, { redirect: "manual" });
      assert.equal(r.status, 307, legacy);
      assert.equal(r.headers.get("location"), canonical, legacy);
    }
    assert.equal((await fetch(site + "/unknown-route")).status, 404);

    // J19: the header's sign-in link keeps the validated path, query and fragment on both
    // job aliases; signing in lands there once, and Back never returns to the login step.
    for (const alias of ["/job/", "/jobs/"]) {
      const target = alias + postId + "?ref=mail#questions";
      await page.goto(site + target);
      const link = page.locator('header a[href^="/login"]:visible').first();
      await page.waitForFunction(
        (want) =>
          [...document.querySelectorAll('header a[href^="/login"]')].some(
            (a) => a.getAttribute("href") === want,
          ),
        "/login?returnTo=" + encodeURIComponent(target),
      );
      assert.equal(
        await link.getAttribute("href"),
        "/login?returnTo=" + encodeURIComponent(target),
        alias,
      );
      if (alias === "/jobs/") {
        await link.click();
        await page.waitForURL(/\/login\?returnTo=/);
        await signIn(page, "a");
        await page.waitForURL(site + target);
        assert.equal(await page.evaluate(() => location.hash), "#questions");
        await page.goBack();
        await page.waitForTimeout(300);
        assert.doesNotMatch(
          page.url(),
          /\/login/,
          "the login step was replaced",
        );
        // Consumed once: a later plain sign-in goes to the default, not the old target.
        await page.goto(site + "/home");
        await page.getByRole("button", { name: "Sign out" }).first().click();
        await page.getByRole("link", { name: "Sign in" }).first().waitFor();
        await page.goto(site + "/login");
        await signIn(page, "a");
        await page.waitForURL(site + "/home");
        await page.getByRole("button", { name: "Sign out" }).first().click();
        await page.getByRole("link", { name: "Sign in" }).first().waitFor();
      }
    }

    // J19: a protected destination keeps its query and fragment through sign-in.
    await page.goto(site + "/profile?tab=answers#history");
    await page.waitForURL(
      site +
        "/login?returnTo=" +
        encodeURIComponent("/profile?tab=answers#history"),
    );
    await signIn(page, "a");
    await page.waitForURL(site + "/profile?tab=answers#history");

    // J16: an unsent reply survives an ordinary tab switch with no new session or profile read.
    await page.goto(site + "/posts/" + postId);
    const reply = page.getByLabel("Your reply");
    await reply.fill("Unsent answer about hardwax oil");
    const before = profileReads();
    for (const hidden of [true, false])
      await page.evaluate((value) => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          get: () => value,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    await page.waitForTimeout(500);
    assert.equal(await reply.inputValue(), "Unsent answer about hardwax oil");
    assert.equal(
      profileReads(),
      before,
      "hide/show must not re-read the profile",
    );

    // J4: another tab switches to B while A's form has text and a submission in flight.
    await page.goto(site + "/profile/" + expert);
    await page.getByRole("button", { name: "Hire me" }).click();
    await page.getByLabel("Offer title").fill("Alice private brief");
    await page
      .getByLabel("Describe the work")
      .fill("Confidential shelving plan for Alice's study.");
    await page.getByLabel("Location").fill("Maadi, Cairo");
    await page.getByLabel(/Budget/).fill("1200");
    await page.getByRole("button", { name: "Send offer" }).click();
    for (let i = 0; i < 50 && !held.length; i++) await page.waitForTimeout(100);
    assert.equal(held.length, 1, "A's offer is in flight");
    const other = await ctx.newPage();
    other.setDefaultTimeout(15000);
    await other.goto(site + "/home");
    await other.getByRole("button", { name: "Sign out" }).first().click();
    await other.getByRole("link", { name: "Sign in" }).first().waitFor();
    await other.goto(site + "/login");
    await signIn(other, "b");
    await other.waitForURL(site + "/home");
    // The first tab, never navigated, must show B's own closed form and nothing of A.
    await page.getByRole("button", { name: "Hire me" }).waitFor();
    assert.equal(await page.getByLabel("Offer title").count(), 0);
    // A's in-flight write settles late: success must not surface under B.
    for (const { route } of held.splice(0))
      await route
        .fulfill({
          status: 201,
          json: { id: "late" },
          headers: { "Access-Control-Allow-Origin": site },
        })
        .catch(() => undefined);
    await page.waitForTimeout(500);
    const text = await page.locator("body").innerText();
    assert.doesNotMatch(text, /Alice private brief|Offer sent|Could not/);
    assert.equal(
      calls.filter((c) => c.path === "/api/jobs/offers" && c.who === "b")
        .length,
      0,
      "B never submits A's offer",
    );

    // J4: a fresh sign-in at the same UID on an unchanged URL is a new viewer as well.
    await page.getByRole("button", { name: "Hire me" }).click();
    await page.getByLabel("Offer title").fill("Bob first-session text");
    await other.getByRole("button", { name: "Sign out" }).first().click();
    await other.getByRole("link", { name: "Sign in" }).first().waitFor();
    await other.goto(site + "/login");
    await signIn(other, "b");
    await other.waitForURL(site + "/home");
    await page.waitForFunction(
      () => !document.body.innerText.includes("Send offer"),
    );
    await page.getByRole("button", { name: "Hire me" }).waitFor();
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      /Bob first-session text/,
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS legacy links, returnTo fragment, hide/show keeps work, A→B and same-UID isolation",
    );
  } finally {
    await ctx.close();
  }
}
