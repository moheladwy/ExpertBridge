// W6 notifications (C18) and branded 404 (C28) with synthetic Firebase, REST and SignalR.
import assert from "node:assert/strict";
import { audit } from "./a11y.mjs";

const profile = "8f5a6c1e-1b2c-4d3e-8f90-123456789abd";

export async function notificationsFlow(browser, site, origin, postId) {
  const commentId = postId.slice(0, -1) + "1";
  const ids = [1, 2, 3, 4, 5, 6].map((n) => postId.slice(0, -2) + "a" + n);
  const now = Date.now();
  const rows = [
    {
      id: ids[0],
      recipientId: profile,
      message: "Dina replied to your question",
      isRead: false,
      createdAt: new Date(now - 60_000).toISOString(),
      actionUrl: `/posts/${postId}/#comment-${commentId}`,
    },
    {
      id: ids[1],
      recipientId: profile,
      message: "Suspicious link notice",
      isRead: false,
      createdAt: new Date(now - 120_000).toISOString(),
      actionUrl: "https://evil.example/home",
    },
    {
      id: ids[2],
      recipientId: profile,
      message: "Your offer was accepted",
      isRead: true,
      createdAt: new Date(now - 3600_000).toISOString(),
      actionUrl: "/my-jobs",
    },
    {
      // Comment-vote notices carry a relative URL (NotificationFacade.cs:128-129).
      id: ids[4],
      recipientId: profile,
      message: "Your comment received a new vote",
      isRead: true,
      createdAt: new Date(now - 7200_000).toISOString(),
      actionUrl: `posts/${postId}/#comment-${commentId}`,
    },
    {
      id: "foreign",
      recipientId: "someone-else",
      message: "Not yours",
      isRead: false,
      createdAt: new Date().toISOString(),
    },
  ];
  const calls = [];
  const sockets = [];
  const hub = { down: true };
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const account = {
    localId: "w6-user",
    email: "w6@example.invalid",
    emailVerified: true,
    lastLoginAt: "1797800000000",
    createdAt: "1797800000000",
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
      calls.push({ m: req.method(), path: url.pathname });
      if (req.headers().authorization !== "Bearer synthetic-local-session")
        return reply({}, 401);
      if (url.pathname === "/api/profiles")
        return reply({
          id: profile,
          email: account.email,
          isOnboarded: true,
          isBanned: false,
        });
      if (url.pathname === "/api/notifications" && req.method() === "GET")
        return reply(rows);
      if (url.pathname === "/api/notifications" && req.method() === "PATCH")
        return reply({}, 204);
      if (/^\/api\/notifications\/[^/]+\/read$/.test(url.pathname))
        return reply({}, 204);
      if (url.pathname === "/api/notificationsHub/negotiate")
        return hub.down
          ? reply({}, 503)
          : reply({
              connectionId: "notice-socket-" + sockets.length,
              connectionToken: "t" + sockets.length,
              negotiateVersion: 1,
              availableTransports: [
                { transport: "WebSockets", transferFormats: ["Text"] },
              ],
            });
      return reply({}, 404);
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const frame = (o) => JSON.stringify(o) + "\x1e";
    await page.routeWebSocket("**/*", (ws) => {
      assert.equal(new URL(ws.url()).pathname, "/api/notificationsHub");
      const connection = "notice-socket-" + sockets.length;
      sockets.push(ws);
      ws.onMessage((packet) => {
        for (const part of packet.toString().split("\x1e").filter(Boolean)) {
          const msg = JSON.parse(part);
          if (msg.protocol) ws.send("{}\x1e");
          else if (msg.type === 1 && msg.target === "GetConnectionId")
            ws.send(
              frame({
                type: 3,
                invocationId: msg.invocationId,
                result: connection,
              }),
            );
        }
      });
    });

    // C18 is protected; C28 is a branded real 404 that still works without JavaScript.
    await page.goto(site + "/notifications");
    await page.waitForURL(site + "/login?returnTo=%2Fnotifications");
    const nojs = await browser.newPage({ javaScriptEnabled: false });
    const missing = await nojs.goto(site + "/no-such-page");
    assert.equal(missing.status(), 404);
    assert.deepEqual(await nojs.locator("h1").allInnerTexts(), [
      "Page not found",
    ]);
    assert.equal(
      await nojs.getByRole("link", { name: "Go to the community" }).count(),
      1,
    );
    await nojs.close();
    await page.getByLabel("Email address").fill(account.email);
    await page.getByLabel("Password").fill("local-only");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(site + "/notifications");
    // J7: the inbox reads over REST while the hub is down, and the shell shows the count.
    await page.getByText("2 unread").waitFor();
    await page.getByText(/Live updates are offline/).waitFor();
    assert.equal(sockets.length, 0);
    // The shell badge: a link whose accessible name carries the exact unread count.
    const bell = (name) =>
      page.locator(`header a.eb-bell[aria-label="${name}"]`);
    await bell("Notifications, 2 unread").waitFor();
    assert.equal(await bell("Notifications, 2 unread").innerText(), "2");
    hub.down = false;
    await page.getByRole("button", { name: "Reconnect" }).click();
    await page
      .getByText(/Live updates are offline|Connecting to live updates/)
      .first()
      .waitFor({ state: "detached" });
    assert.equal(sockets.length, 1, "joined the hub once it came back");
    assert.equal(
      await page.getByText("Not yours").count(),
      0,
      "Notifications for other recipients are dropped",
    );
    assert.equal(
      await page
        .getByRole("link", { name: "Dina replied to your question" })
        .getAttribute("href"),
      `/posts/${postId}#comment-${commentId}`,
    );
    // J30: the relative comment-vote link resolves to the canonical rooted anchor.
    assert.equal(
      await page
        .getByRole("link", { name: "Your comment received a new vote" })
        .getAttribute("href"),
      `/posts/${postId}#comment-${commentId}`,
    );
    assert.equal(
      await page.getByRole("link", { name: "Suspicious link notice" }).count(),
      0,
      "Unsafe targets render as text",
    );
    await page.getByText("Suspicious link notice").waitFor();
    await audit(page);

    // Live push, then single and bulk reconciliation.
    sockets.at(-1).send(
      frame({
        type: 1,
        target: "ReceiveNotification",
        arguments: [
          {
            id: ids[3],
            recipientId: profile,
            message: "New job question",
            isRead: false,
            createdAt: new Date().toISOString(),
            actionUrl: "/job/" + postId + "#questions",
          },
        ],
      }),
    );
    await page.getByText("3 unread").waitFor();
    assert.equal(
      (await page.locator(".eb-notices > li").first().innerText()).includes(
        "New job question",
      ),
      true,
      "Newest first",
    );
    await bell("Notifications, 3 unread").waitFor();
    await page.getByRole("button", { name: "Mark as read" }).first().click();
    await page.getByText("2 unread").waitFor();
    assert.ok(
      calls.some(
        (c) =>
          c.m === "PATCH" && c.path === `/api/notifications/${ids[3]}/read`,
      ),
    );
    // One session-owned count across routes: no re-read on navigation.
    const reads = () =>
      calls.filter((c) => c.m === "GET" && c.path === "/api/notifications")
        .length;
    const readsBefore = reads();
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .first()
      .getByRole("link", { name: "Home" })
      .click();
    await page.waitForURL(site + "/home");
    await bell("Notifications, 2 unread").waitFor();
    await bell("Notifications, 2 unread").click();
    await page.waitForURL(site + "/notifications");
    await page.getByText("2 unread").waitFor();
    assert.equal(reads(), readsBefore, "the shared inbox is not re-read");
    await page.getByRole("button", { name: "Mark all as read" }).click();
    await page.getByText("You’re all caught up.").waitFor();
    await bell("Notifications").waitFor();
    assert.ok(
      calls.some((c) => c.m === "PATCH" && c.path === "/api/notifications"),
    );

    // Reconnect: a notice created while the hub is away arrives through the catch-up read.
    rows.push({
      id: ids[5],
      recipientId: profile,
      message: "Catch-up notice",
      isRead: false,
      createdAt: new Date().toISOString(),
      actionUrl: "/offers",
    });
    sockets.at(-1).close({ code: 1011 });
    await page
      .getByText(/Live updates are offline|Connecting to live updates/)
      .first()
      .waitFor();
    // Automatic reconnect may win the race; otherwise the member reconnects manually.
    await page
      .getByRole("button", { name: "Reconnect" })
      .click({ timeout: 3000 })
      .catch(() => undefined);
    await page.getByText("Catch-up notice").waitFor({ timeout: 30000 });
    await page.getByText("1 unread").waitFor();
    assert.equal(
      await page.getByText("Dina replied to your question").count(),
      1,
      "rows survive the dropped hub without duplicates",
    );
    assert.ok(sockets.length >= 2, "A new hub connection was opened");
    await page
      .getByRole("link", { name: "Dina replied to your question" })
      .click();
    await page.waitForURL(site + `/posts/${postId}#comment-${commentId}`);
    // 99+ visually, exact count for assistive technology.
    rows.splice(
      0,
      rows.length,
      ...Array.from({ length: 120 }, (_, i) => ({
        id: postId.slice(0, -3) + String(100 + i),
        recipientId: profile,
        message: "Bulk " + i,
        isRead: false,
        createdAt: new Date(now - i * 1000).toISOString(),
      })),
    );
    await page.goto(site + "/notifications");
    await bell("Notifications, 120 unread").waitFor();
    assert.equal(await bell("Notifications, 120 unread").innerText(), "99+");
    console.log(
      "PASS C18 REST inbox with hub down, shell unread badge across routes (99+), recipient filter, safe and relative targets, live push, mark read/all, reconnect catch-up, deep link; C28 branded 404",
    );
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
}
