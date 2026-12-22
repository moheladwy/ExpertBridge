// No external accounts: synthetic SDK wire responses exist only in this isolated browser context.
import assert from "node:assert/strict";
import { audit } from "./a11y.mjs";
export async function projectFlow(browser, site, origin, id) {
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  try {
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const chatId = "1c16c943-c82b-4651-9e00-865ab46cc4dd";
    const job = {
      id,
      chatId,
      authorId: "hirer",
      workerId: "worker",
      title: "Build oak bookshelves",
      status: "Accepted",
      area: "Maadi, Cairo",
      actualCost: 850,
    };
    const message = {
      id: "m1",
      senderId: "hirer",
      chatId,
      createdAt: "2026-01-01T10:00:00Z",
      content: "Monday at 10 works.",
    };
    const account = {
      localId: "w1-user",
      email: "worker@example.invalid",
      emailVerified: true,
      lastLoginAt: String(Date.now()),
      createdAt: String(Date.now()),
    };
    const calls = [];
    let outsider = false,
      channel;
    const hub = { down: false };
    let history = [message];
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
      if (
        url.hostname === "identitytoolkit.googleapis.com" &&
        url.searchParams.get("key") === "demo-test-only"
      ) {
        if (url.pathname.endsWith(":signInWithPassword"))
          return reply({
            ...account,
            idToken: "synthetic-local-session",
            refreshToken: "local-placeholder",
            expiresIn: "3600",
          });
        if (url.pathname.endsWith(":lookup"))
          return reply({ users: [account] });
      }
      if (url.origin !== origin) return route.abort();
      calls.push([req.method(), url.pathname]);
      if (req.headers().authorization !== "Bearer synthetic-local-session")
        return reply({}, 401);
      if (url.pathname === "/api/profiles")
        return reply({
          id: outsider ? "third" : "worker",
          email: account.email,
          isOnboarded: true,
          isBanned: false,
        });
      if (url.pathname === "/api/jobs/" + id)
        return reply(job, outsider ? 404 : 200);
      if (url.pathname === "/api/messagingHub/negotiate")
        return hub.down
          ? reply({}, 503)
          : reply({
              connectionId: "test-socket",
              connectionToken: "test-session",
              negotiateVersion: 1,
              availableTransports: [
                { transport: "WebSockets", transferFormats: ["Text"] },
              ],
            });
      if (url.pathname === "/api/messages") {
        if (req.method() === "GET" && url.searchParams.get("chatId") === chatId)
          return reply(history);
        if (req.method() === "POST") {
          assert.deepEqual(req.postDataJSON(), {
            chatId,
            content: "See you then.",
          });
          return reply({
            ...message,
            senderId: "worker",
            id: "m2",
            content: "See you then.",
          });
        }
      }
      return reply({}, 400);
    });
    const frame = (target, ...args) =>
      JSON.stringify({ type: 1, target, arguments: args }) + "\x1e";
    await page.routeWebSocket("**/*", (ws) => {
      assert.equal(new URL(ws.url()).pathname, "/api/messagingHub");
      channel = ws;
      ws.onMessage((packet) => {
        if (packet.toString().includes('"protocol"')) {
          ws.send("{}\x1e");
          ws.send(frame("ReceiveMessage", message));
          ws.send(frame("MessagingReady"));
        }
      });
    });
    await page.addInitScript(() =>
      localStorage.setItem("draft", "legacy-unowned-sentinel"),
    );
    await page.goto(site + "/my-jobs/" + id);
    async function login() {
      await page.getByLabel("Email address").fill(account.email);
      await page.getByLabel("Password").fill("local-only");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
    }
    await page.getByLabel("Email address").waitFor();
    assert.deepEqual(calls, []);
    await login();
    await page.getByText("Connected", { exact: true }).waitFor();
    assert.equal(await page.getByText(message.content).count(), 1);
    await page.getByLabel("Write a message").fill("See you then.");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByText("See you then.").waitFor();
    channel.send(
      frame("ReceiveMessage", {
        ...message,
        id: "m3",
        content: "Bring the sketch.",
      }),
    );
    await page.getByText("Bring the sketch.").waitFor();
    // Identity reconciliation (PUT /api/users) runs once per account, like the legacy client.
    assert.equal(calls.filter((c) => c[1] === "/api/users").length, 1);
    assert.equal(
      calls.filter((c) => c.join(" ") === "GET /api/notifications").length,
      1,
      "one session-owned inbox read for the shell badge",
    );
    // History is read at once (not after the hub joins), again on joining, then one POST.
    // The shell's unread badge reads the inbox for the session (#413 J7).
    assert.deepEqual(
      calls
        .filter(
          (c) =>
            c[1] !== "/api/users" &&
            c.join(" ") !== "GET /api/notifications" &&
            c.join(" ") !== "POST /api/notificationsHub/negotiate",
        )
        .map((c) => c.join(" "))
        .sort(),
      [
        "GET /api/jobs/" + id,
        "GET /api/messages",
        "GET /api/messages",
        "GET /api/profiles",
        "POST /api/messagingHub/negotiate",
        "POST /api/messages",
      ].sort(),
    );
    for (const width of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => document.fonts.ready);
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth <= innerWidth
          ? null
          : [...document.querySelectorAll("body *")]
              .filter(
                (el) => el.getBoundingClientRect().right > innerWidth + 0.5,
              )
              .slice(0, 6)
              .map(
                (el) =>
                  `${el.tagName.toLowerCase()}.${el.className}@${Math.round(el.getBoundingClientRect().right)}`,
              ),
      );
      assert.equal(overflow, null, `horizontal overflow at ${width}px`);
      await audit(page);
      if (process.env.W1_SCREENSHOTS)
        await page.screenshot({
          path: `${process.env.W1_SCREENSHOTS}/participant-${width}.png`,
          fullPage: true,
        });
    }
    // J7: with the hub unavailable, history still loads and a deliberate send still works.
    hub.down = true;
    await page.reload();
    await page
      .getByText("Live updates are offline. Messages still load and send.")
      .waitFor();
    await page.getByText(message.content).waitFor();
    await page.getByLabel("Write a message").fill("See you then.");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByText("See you then.").waitFor();
    assert.equal(
      await page.getByRole("alert").filter({ hasText: /\S/ }).count(),
      0,
    );
    // Times are exact and the log follows the newest message, offering a jump when scrolled up.
    hub.down = false;
    history = Array.from({ length: 40 }, (_, i) => ({
      ...message,
      id: "h" + i,
      content: "History line " + i,
      createdAt: new Date(Date.UTC(2026, 0, 1, 9, i)).toISOString(),
    }));
    await page.reload();
    await page.getByText("Connected", { exact: true }).waitFor();
    await page.getByText("History line 39").waitFor();
    const log = page.getByRole("log", { name: "Messages" });
    const atEnd = () =>
      log.evaluate(
        (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 48,
      );
    await page.waitForFunction(() => {
      const el = document.querySelector('[role="log"]');
      return el && el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    });
    assert.equal(
      await log.locator("time").first().getAttribute("datetime"),
      history[0].createdAt,
    );
    await log.evaluate((el) => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event("scroll"));
    });
    channel.send(
      frame("ReceiveMessage", { ...message, id: "late", content: "Late line" }),
    );
    await page.getByRole("button", { name: "Jump to latest message" }).click();
    assert.ok(await atEnd());
    await page
      .getByRole("button", { name: "Jump to latest message" })
      .waitFor({ state: "detached" });
    history = [message];
    await page.reload();
    await page.getByText("Connected", { exact: true }).waitFor();
    await page.getByLabel("Write a message").fill("unsent private text");
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true }),
      ),
    );
    await page.getByText("Checking access…").waitFor();
    assert.ok(!(await page.content()).includes(job.title));
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      ),
    );
    await page.getByText("Connected", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("Write a message").inputValue(), "");
    assert.equal(
      await page.evaluate(() => localStorage.getItem("draft")),
      "legacy-unowned-sentinel",
    );
    await page.getByRole("button", { name: "Sign out" }).click();
    // J20: signing out replaces the private page with sign-in, keeping the project as returnTo.
    // The project's own guest form renders first, until that replacement commits (a few
    // milliseconds, or hundreds on a slow CPU); typing into it races the swap and can leave
    // the login form empty. Act only once the login page has replaced the project.
    await page.waitForURL(
      site + "/login?returnTo=" + encodeURIComponent("/my-jobs/" + id),
    );
    await page
      .getByRole("heading", { level: 1, name: "Welcome back" })
      .waitFor();
    assert.equal(
      await page
        .getByRole("heading", { name: "Sign in to your project" })
        .count(),
      0,
    );
    assert.ok(!(await page.content()).includes(message.content));
    outsider = true;
    calls.length = 0;
    await login();
    await page.waitForURL(site + "/my-jobs/" + id);
    await page.getByText("Project not found or no longer available.").waitFor();
    // Only the shell's session-owned inbox reads accompany the denied project read.
    assert.deepEqual(
      calls.map((c) => c[1]).filter((p) => !p.startsWith("/api/notifications")),
      ["/api/profiles", "/api/jobs/" + id],
    );
    assert.ok(!(await page.content()).includes(job.title));
    console.log(
      "PASS synthetic Firebase and SignalR browser flow: guest, worker, send, receive, logout, outsider",
    );
  } finally {
    await ctx.close();
  }
}
