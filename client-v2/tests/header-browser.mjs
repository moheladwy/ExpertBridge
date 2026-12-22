// Global header: search dialog with per-owner recents (J6), self-profile shortcut (J6), phone
// menu and sign-out outcomes (J20), theme System/legacy choice and password reveal (J21).
import assert from "node:assert/strict";
import { audit } from "./a11y.mjs";

const me = "8f5a6c1e-1b2c-4d3e-8f90-123456789abd";
const account = {
  localId: "header-user",
  email: "header@example.invalid",
  emailVerified: true,
  lastLoginAt: "1797800000000",
  createdAt: "1797800000000",
};

async function context(browser, site, origin, calls, options = {}) {
  const ctx = await browser.newContext({ serviceWorkers: "block", ...options });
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
    if (url.hostname === "identitytoolkit.googleapis.com") {
      const op = url.pathname.split(":").pop();
      if (op === "signInWithPassword")
        return reply({
          ...account,
          idToken: "synthetic-local-session",
          refreshToken: "local-placeholder",
          expiresIn: "3600",
        });
      if (op === "lookup") return reply({ users: [account] });
    }
    if (url.origin !== origin) return route.abort();
    calls.push(url.pathname + url.search);
    if (url.pathname.startsWith("/api/search/")) return reply([]);
    if (url.pathname.endsWith("/feed")) return reply([]);
    if (req.headers().authorization !== "Bearer synthetic-local-session")
      return reply({}, 401);
    if (url.pathname === "/api/profiles")
      return reply({
        id: me,
        firstName: "Amr",
        lastName: "Salem",
        email: account.email,
        isOnboarded: true,
        isBanned: false,
      });
    return reply({}, 404);
  });
  return ctx;
}
const dialogOpen = (page, selector) =>
  page.evaluate((s) => document.querySelector(s)?.open === true, selector);
async function until(check, message) {
  for (let i = 0; i < 60; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(message);
}

export async function headerFlow(browser, site, origin) {
  const calls = [];
  const ctx = await context(browser, site, origin, calls);
  try {
    // The legacy client's shared history on this origin must never be imported.
    await ctx.addInitScript(() => {
      if (!sessionStorage.getItem("seeded")) {
        sessionStorage.setItem("seeded", "1");
        localStorage.setItem(
          "recentSearches",
          JSON.stringify([{ term: "legacy secret", type: "posts" }]),
        );
      }
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1280, height: 900 });
    const search = page.locator("dialog.eb-search-dialog");

    // J6 guest: keyboard shortcut, validation, category choice and Enter.
    await page.goto(site + "/home");
    await page.getByRole("link", { name: "Sign in" }).first().waitFor();
    await page.keyboard.press("Control+k");
    await until(() => dialogOpen(page, "dialog.eb-search-dialog"), "Ctrl+K");
    assert.equal(await search.getByText("legacy secret").count(), 0);
    assert.equal(await search.getByText("Recent searches").count(), 0);
    assert.equal(
      await search.getByRole("link", { name: "My jobs" }).count(),
      0,
    );
    await search.getByRole("link", { name: "Browse all jobs" }).waitFor();
    await search.getByLabel("Search for").fill("x");
    await search.getByLabel("Search for").press("Enter");
    await search.getByText("Type at least 2 characters.").waitFor();
    await search.getByRole("radio", { name: "Jobs" }).check();
    await search.getByLabel("Search for").fill("chairs");
    await audit(page);
    await search.getByLabel("Search for").press("Enter");
    await page.waitForURL(site + "/search/jobs?query=chairs");
    assert.equal(await dialogOpen(page, "dialog.eb-search-dialog"), false);
    // Suggestions run the typed text in another category, or as a remote-jobs search.
    await page
      .getByRole("button", { name: "Search", exact: true })
      .first()
      .click();
    await search.getByLabel("Search for").fill("oak");
    await search
      .getByRole("button", { name: "Search people for oak", exact: true })
      .click();
    await page.waitForURL(site + "/search/u?query=oak");
    await page
      .getByRole("button", { name: "Search", exact: true })
      .first()
      .click();
    await search.getByLabel("Search for").fill("walnut");
    await search
      .getByRole("button", { name: "Remote jobs for walnut", exact: true })
      .click();
    await page.waitForURL(site + "/search/jobs?query=walnut&isRemote=true");
    // Five most recent, newest first, replayed in their own category (Posts is the default).
    for (const term of ["pine", "teak", "ash"]) {
      await page
        .getByRole("button", { name: "Search", exact: true })
        .first()
        .click();
      await search.getByLabel("Search for").fill(term);
      await search.getByLabel("Search for").press("Enter");
      await page.waitForURL(new RegExp(`query=${term}$`));
    }
    await page
      .getByRole("button", { name: "Search", exact: true })
      .first()
      .click();
    const recent = search.getByRole("region", { name: "Recent searches" });
    await recent.waitFor();
    assert.deepEqual(
      (await recent.getByRole("button").allInnerTexts())
        .filter((t) => t !== "Clear")
        .map((t) => t.replace(/\s+/g, " ").trim()),
      [
        "ash · Posts",
        "teak · Posts",
        "pine · Posts",
        "walnut · Jobs",
        "oak · People",
      ],
    );
    await recent
      .getByRole("button", { name: "Search people again for oak" })
      .click();
    await page.waitForURL(site + "/search/u?query=oak");
    console.log(
      "PASS J6 guest search dialog: shortcut, validation, categories, suggestions, five recents, replay",
    );

    // J6 member: own history only, self-profile and job shortcuts on both layouts.
    await page.goto(site + "/login?returnTo=%2Fhome");
    await page.getByLabel("Email address").fill(account.email);
    await page.getByLabel("Password").fill("local-only");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(site + "/home");
    const profileLink = page.getByRole("link", { name: "My profile" });
    await profileLink.first().waitFor();
    assert.equal(await profileLink.first().getAttribute("href"), "/profile");
    await page.keyboard.press("Control+k");
    await until(
      () => dialogOpen(page, "dialog.eb-search-dialog"),
      "member Ctrl+K",
    );
    assert.equal(await search.getByText("chairs").count(), 0);
    assert.equal(await search.getByText("Recent searches").count(), 0);
    await search.getByRole("link", { name: "My jobs" }).waitFor();
    await search.getByLabel("Search for").fill("member only");
    await search.getByLabel("Search for").press("Enter");
    await page.waitForURL(site + "/search/p?query=member+only");
    const memberKey = await page.evaluate(() =>
      Object.keys(localStorage).filter((k) =>
        k.startsWith("eb.search.recent.v1:member:"),
      ),
    );
    assert.equal(memberKey.length, 1);
    console.log(
      "PASS J6 member history isolated by UID, profile and job shortcuts",
    );

    // J20/J21 failed sign-out stays signed in with a visible reason and can be retried.
    await page.goto(site + "/home");
    await page.goto(site + "/profile");
    await page.getByRole("heading", { level: 1, name: "Amr Salem" }).waitFor();
    // Firebase clears its redirect record before the signed-in user; failing that step makes
    // signOut reject while the account is still signed in.
    await page.evaluate(() => {
      const original = Storage.prototype.removeItem;
      window.__restoreDelete = () => {
        Storage.prototype.removeItem = original;
      };
      Storage.prototype.removeItem = function (key) {
        if (
          this === window.sessionStorage &&
          String(key).startsWith("firebase:")
        )
          throw new DOMException("Blocked by test", "SecurityError");
        return original.call(this, key);
      };
    });
    await page.getByRole("button", { name: "Sign out" }).first().click();
    await page
      .getByText(/Sign-out did not finish/)
      .first()
      .waitFor();
    assert.equal(new URL(page.url()).pathname, "/profile");
    await page.evaluate(() => window.__restoreDelete());
    await page.getByRole("button", { name: "Sign out" }).first().click();
    await page.waitForURL(site + "/login?returnTo=%2Fprofile");
    await page.goBack();
    await page.waitForURL(site + "/home");
    assert.equal(await page.getByText("Sign-out did not finish").count(), 0);
    // Back on the guest's device, the guest history is still theirs and the member's is not.
    // Opened before the restored page has re-checked identity, then filled in once it has.
    await page.keyboard.press("Control+k");
    await until(
      () => dialogOpen(page, "dialog.eb-search-dialog"),
      "guest again",
    );
    // The page behind the modal is inert, so wait on the DOM for the guest header.
    await page.waitForFunction(() =>
      [...document.querySelectorAll("header a")].some(
        (a) => a.textContent.trim() === "Sign in",
      ),
    );
    await search.getByRole("region", { name: "Recent searches" }).waitFor();
    assert.equal(await search.getByText("member only").count(), 0);
    assert.ok((await search.getByText("teak").count()) > 0);
    await page.keyboard.press("Escape");
    console.log(
      "PASS J20 sign-out failure is reported and retryable; success replaces the private page",
    );

    // J20 phone menu: same-path and query-only selections, Escape and focus restoration.
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(site + "/home?ref=mail");
    const menuButton = page.getByRole("button", { name: "Menu", exact: true });
    // The server-rendered button opens the menu once React has attached its handler (like
    // every client control; the legacy client rendered nothing before its JavaScript ran).
    // On a slow main thread, wait for that instead of tapping an inert button.
    await menuButton.evaluate(
      (button) =>
        new Promise((resolve) => {
          const ready = () =>
            Object.keys(button).some((k) => k.startsWith("__reactProps$"))
              ? resolve(undefined)
              : requestAnimationFrame(ready);
          ready();
        }),
    );
    for (const name of ["Community", "Community"]) {
      await menuButton.click();
      await until(() => dialogOpen(page, "dialog.eb-menu"), "menu opens");
      await page.locator("dialog.eb-menu").getByRole("link", { name }).click();
      await until(
        async () => !(await dialogOpen(page, "dialog.eb-menu")),
        "menu closes on a same-path or query-only selection",
      );
      await page.waitForURL(site + "/home");
    }
    await menuButton.click();
    await until(() => dialogOpen(page, "dialog.eb-menu"), "menu reopens");
    await page.keyboard.press("Escape");
    await until(
      async () => !(await dialogOpen(page, "dialog.eb-menu")),
      "Escape",
    );
    assert.equal(
      await page.evaluate(() =>
        document.activeElement?.getAttribute("aria-label"),
      ),
      "Menu",
    );
    // The search dialog is reachable on the phone layout too.
    await page
      .getByRole("button", { name: "Search", exact: true })
      .first()
      .click();
    await until(
      () => dialogOpen(page, "dialog.eb-search-dialog"),
      "phone search",
    );
    await page.keyboard.press("Escape");
    console.log(
      "PASS J20 phone menu closes on every selection, Escape and focus return",
    );

    // J21 theme: explicit choices persist; System follows the OS live.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(site + "/AboutUs");
    const isDark = () =>
      page.evaluate(() => document.documentElement.classList.contains("dark"));
    const themeButton = page.getByRole("button", { name: /^Theme: / });
    await themeButton.click();
    await page
      .getByRole("group", { name: "Theme" })
      .getByRole("button", { name: "Dark" })
      .click();
    assert.equal(await isDark(), true);
    assert.equal(
      await page.evaluate(() => localStorage.getItem("span.theme")),
      "dark",
    );
    assert.equal(await themeButton.getAttribute("aria-label"), "Theme: Dark");
    await page.reload();
    assert.equal(await isDark(), true);
    await themeButton.click();
    const system = page
      .getByRole("group", { name: "Theme" })
      .getByRole("button", { name: "System" });
    await system.focus();
    await page.keyboard.press("Enter");
    assert.equal(await isDark(), false);
    assert.equal(
      await page.evaluate(() => localStorage.getItem("span.theme")),
      "system",
    );
    await page.emulateMedia({ colorScheme: "dark" });
    await until(isDark, "System follows an OS change to dark");
    await page.emulateMedia({ colorScheme: "light" });
    await until(
      async () => !(await isDark()),
      "System follows an OS change to light",
    );
    await themeButton.click();
    await page.keyboard.press("Escape");
    assert.equal(
      await page.getByRole("group", { name: "Theme" }).isVisible(),
      false,
    );

    // J21 password reveal is keyboard-operable and never doubles as the field's label.
    await page.goto(site + "/login");
    const password = page.getByLabel("Password");
    await password.fill("secret-value");
    const show = page.getByRole("button", { name: "Show password" });
    await show.focus();
    await page.keyboard.press("Enter");
    assert.equal(await password.getAttribute("type"), "text");
    await page.getByRole("button", { name: "Hide password" }).click();
    assert.equal(await password.getAttribute("type"), "password");
    await page.goto(site + "/signup");
    await page.getByRole("button", { name: "Show confirm password" }).click();
    assert.equal(
      await page.getByLabel("Confirm password").getAttribute("type"),
      "text",
    );
    assert.equal(
      await page.getByLabel("Create password").getAttribute("type"),
      "password",
    );
    await audit(page);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }

  // J21 legacy theme on the same origin: honored only when no v2 choice exists.
  for (const [seed, expected] of [
    [{ "vite-ui-theme": "dark" }, true],
    [{ "vite-ui-theme": "dark", "span.theme": "light" }, false],
  ]) {
    const legacy = await context(browser, site, origin, [], {
      colorScheme: "light",
    });
    try {
      await legacy.addInitScript((values) => {
        if (!sessionStorage.getItem("seeded")) {
          sessionStorage.setItem("seeded", "1");
          for (const [k, v] of Object.entries(values))
            localStorage.setItem(k, v);
        }
      }, seed);
      const page = await legacy.newPage();
      await page.goto(site + "/AboutUs");
      await page.getByRole("button", { name: /^Theme: / }).waitFor();
      await until(
        async () =>
          (await page.evaluate(() =>
            document.documentElement.classList.contains("dark"),
          )) === expected,
        JSON.stringify(seed),
      );
      assert.equal(
        await page.evaluate(() => localStorage.getItem("span.theme")),
        expected ? "dark" : "light",
      );
    } finally {
      await legacy.close();
    }
  }
  console.log(
    "PASS J21 theme Light/Dark/System with OS changes, legacy choice once, password reveal",
  );
}
