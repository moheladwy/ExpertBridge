// W3 community journeys (C02, C03, C05, C06) with synthetic Firebase and API responses.
import assert from "node:assert/strict";
import { audit } from "./a11y.mjs";

const profile = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
const other = "8f5a6c1e-1b2c-4d3e-8f90-123456789abd";
const words =
  "Use a deeper front edge and hide a support along the back of the shelf.";

export async function postsFlow(browser, site, origin, postId) {
  const ids = [postId, ...[1, 2, 3].map((n) => postId.slice(0, -1) + n)];
  const row = (id, i, extra = {}) => ({
    id,
    title: [
      "What finish brings out the grain in oak?",
      "How do I keep oak shelves from sagging?",
      "How much space does a sliding door need?",
      "Which glue for outdoor teak?",
    ][i],
    content: words,
    author: {
      id: i === 0 ? profile : other,
      userId: "hidden-identity",
      firstName: ["Amr", "Nour", "Salma", "Karim"][i],
      lastName: "Test",
      jobTitle: "Interiors",
    },
    createdAt: new Date(
      Date.now() - (i + 1) * 3600_000 * (i === 2 ? 0.1 : 1),
    ).toISOString(),
    upvotes: [3, 40, 1, 2][i],
    downvotes: 0,
    comments: [0, 1, 60, 0][i],
    isUpvoted: false,
    isDownvoted: false,
    tags: [{ englishName: "Woodworking" }],
    medias: [],
    ...extra,
  });
  const calls = [];
  const state = { owner: profile, editStatus: 200, signedIn: false };
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const account = {
    localId: "w3-user",
    email: "w3@example.invalid",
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
      const auth = req.headers().authorization ?? null;
      const body = req.postDataJSON?.() ?? null;
      // Discovery panels (W6) are optional side reads; this flow asserts the feed calls only.
      if (/\/(suggested|similar|top-reputation)$/.test(url.pathname))
        return route.fulfill({
          status: 404,
          json: {},
          headers: { "Access-Control-Allow-Origin": site },
        });
      // The thread read (#413 J13) is a side read here; like the API, an existing parent
      // answers with its (here empty) list. This flow asserts the resource calls only.
      if (/^\/api\/(posts|jobPostings)\/[^/]+\/comments$/.test(url.pathname))
        return route.fulfill({
          status: 200,
          json: [],
          headers: { "Access-Control-Allow-Origin": site },
        });
      calls.push({ method: req.method(), path: url.pathname, auth, body });
      if (url.pathname === "/api/posts/feed") {
        const page = body.page;
        return reply({
          posts:
            page === 1
              ? [row(ids[0], 0), row(ids[1], 1)]
              : [row(ids[2], 2), row(ids[1], 1)],
          pageInfo:
            page === 1
              ? {
                  hasNextPage: true,
                  endCursor: 0.5,
                  nextIdCursor: ids[1],
                  embedding: "[0.1]",
                }
              : { hasNextPage: false },
        });
      }
      if (auth !== "Bearer synthetic-local-session") return reply({}, 401);
      if (url.pathname === "/api/profiles")
        return reply({
          id: profile,
          email: account.email,
          isOnboarded: true,
          isBanned: false,
        });
      if (url.pathname === `/api/posts/${ids[0]}/upvote`)
        return reply(row(ids[0], 0, { upvotes: 4, isUpvoted: true }));
      if (url.pathname === `/api/posts/${ids[0]}`) {
        if (req.method() === "PATCH") {
          if (state.editStatus !== 200) return reply({}, state.editStatus);
          return reply(row(ids[0], 0, body));
        }
        return reply(
          row(ids[0], 0, {
            author: { ...row(ids[0], 0).author, id: state.owner },
          }),
        );
      }
      if (url.pathname === "/api/posts" && req.method() === "POST")
        return reply(row(ids[0], 0, body), 201);
      return reply({}, 404);
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));

    // C02 guest: anonymous feed, cursor paging without duplicates, local sorting and sign-in links.
    await page.goto(site + "/home");
    await page
      .getByRole("link", { name: "How do I keep oak shelves from sagging?" })
      .waitFor();
    assert.equal(calls[0].auth, null);
    assert.deepEqual(calls[0].body, { pageSize: 10, page: 1 });
    // Automatic paging may load page 2 first when the button scrolls into view (J10); either
    // path must end with the merged page-2 result asserted below.
    await page
      .getByRole("button", { name: "Show more questions" })
      .click({ timeout: 3000 })
      .catch(() => undefined);
    await page.getByText("You’re all caught up.").waitFor();
    assert.deepEqual(calls[1].body, {
      pageSize: 10,
      page: 2,
      after: 0.5,
      lastIdCursor: ids[1],
      embedding: "[0.1]",
    });
    const titles = () => page.locator("article h2").allInnerTexts();
    assert.equal(
      (await titles()).length,
      3,
      "Duplicates across pages are merged",
    );
    await page.getByRole("button", { name: "Most upvoted" }).click();
    assert.equal(
      (await titles())[0],
      "How do I keep oak shelves from sagging?",
    );
    await page.getByRole("button", { name: "Trending" }).click();
    assert.equal(
      (await titles())[0],
      "How much space does a sliding door need?",
    );
    await page.getByRole("button", { name: "Recommended" }).click();
    assert.equal(
      await page
        .getByRole("link", { name: "Ask a question" })
        .getAttribute("href"),
      "/login?returnTo=%2Fposts%2Fcreate",
    );
    assert.match(
      await page
        .getByRole("link", { name: /Sign in to vote/ })
        .first()
        .getAttribute("href"),
      /^\/login\?returnTo=%2Ffeed%2F/,
    );
    await audit(page);

    // C06 warm: open from the feed, come back to the same list and position without refetching.
    await page.evaluate(() => window.scrollTo(0, 400));
    const before = calls.length;
    await page
      .getByRole("link", { name: "What finish brings out the grain in oak?" })
      .click();
    await page.waitForURL(site + "/feed/" + postId);
    await page
      .getByRole("heading", {
        level: 1,
        name: "What finish brings out the grain in oak?",
      })
      .waitFor();
    assert.equal(
      await page.locator("head link[rel=canonical]").getAttribute("href"),
      "https://staging.example.invalid/posts/" + postId,
    );
    await audit(page);
    await page.getByRole("link", { name: "Back to feed" }).click();
    await page.waitForURL(site + "/home");
    await page
      .getByRole("link", { name: "Which glue for outdoor teak?" })
      .waitFor()
      .catch(() => undefined);
    assert.equal((await titles()).length, 3, "Warm feed keeps loaded pages");
    assert.equal(
      calls.filter((c, i) => i >= before && c.path === "/api/posts/feed")
        .length,
      0,
      "Warm feed is not refetched",
    );
    console.log(
      "PASS C02 guest feed, cursors, sorting, C06 warm entry, canonical and back restore",
    );

    // C03 protected: guest redirect, then member validation, owner-scoped draft and publish.
    await page.goto(site + "/posts/create");
    await page.waitForURL(site + "/login?returnTo=%2Fposts%2Fcreate");
    await page.getByLabel("Email address").fill(account.email);
    await page.getByLabel("Password").fill("local-only");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(site + "/posts/create");
    await page.getByRole("button", { name: "Publish question" }).click();
    await page.getByText("Use at least 3 words.").waitFor();
    await page.getByText("Use at least 10 words.").waitFor();
    assert.ok(
      !calls.some((c) => c.path === "/api/posts" && c.method === "POST"),
    );
    await page
      .getByLabel("Question title")
      .fill("What finish brings out the grain in oak?");
    await page.getByLabel("Details").fill(words);
    await page.reload();
    await page.getByText("We restored your unsaved draft.").waitFor();
    assert.equal(
      await page.getByLabel("Question title").inputValue(),
      "What finish brings out the grain in oak?",
    );
    assert.ok(
      await page.evaluate(() =>
        Object.keys(localStorage).some(
          (k) => k === "eb2:draft:v1:w3-user:post-new",
        ),
      ),
    );
    await audit(page);
    await page.getByRole("button", { name: "Publish question" }).click();
    await page.waitForURL(site + "/posts/" + postId);
    const created = calls.find(
      (c) => c.path === "/api/posts" && c.method === "POST",
    );
    assert.deepEqual(created.body, {
      title: "What finish brings out the grain in oak?",
      content: words,
    });
    assert.equal(created.auth, "Bearer synthetic-local-session");
    assert.ok(
      !(await page.evaluate(() =>
        localStorage.getItem("eb2:draft:v1:w3-user:post-new"),
      )),
      "Draft cleared after publish",
    );
    console.log(
      "PASS C03 guest redirect, validation, owner-scoped draft recovery and publish",
    );

    // C04/C06 member layer: vote state and owner edit entry.
    await page.getByRole("button", { name: /Upvote/ }).click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('button[aria-label^="Upvote"]')
          ?.getAttribute("aria-pressed") === "true",
    );
    await page.getByRole("link", { name: "Edit" }).click();

    // C05: owner edit, failure keeps the draft, success navigates; another user's post is refused.
    await page.waitForURL(site + `/posts/${postId}/edit`);
    await page.getByRole("button", { name: "Save changes" }).waitFor();
    await page
      .getByLabel("Question title")
      .fill("What finish keeps oak grain visible?");
    state.editStatus = 503;
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByText(/Your draft is saved on this device/).waitFor();
    await page.reload();
    await page.getByText("We restored your unsaved draft.").waitFor();
    assert.equal(
      await page.getByLabel("Question title").inputValue(),
      "What finish keeps oak grain visible?",
    );
    state.editStatus = 200;
    // J15: edits follow the API's edit rules, not the publish word counts.
    const patches = () =>
      calls.filter(
        (c) => c.method === "PATCH" && c.path === "/api/posts/" + postId,
      ).length;
    const sent = patches();
    await page.getByLabel("Question title").fill("  ");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByText("Use at least 3 characters.").waitFor();
    assert.equal(patches(), sent, "Empty edits never reach PATCH");
    await page.getByLabel("Question title").fill("Oak repair");
    await page.getByLabel("Details").fill("Replace cracked board");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL(site + "/posts/" + postId);
    const edit = calls
      .filter((c) => c.method === "PATCH" && c.path === "/api/posts/" + postId)
      .pop();
    assert.deepEqual(edit.body, {
      title: "Oak repair",
      content: "Replace cracked board",
    });
    state.owner = other;
    await page.goto(site + `/posts/${postId}/edit`);
    await page.getByText("You can only edit your own posts.").waitFor();
    assert.equal(await page.getByLabel("Question title").count(), 0);
    await audit(page);
    console.log(
      "PASS C05 owner edit, failure with draft recovery, success and other-owner refusal",
    );
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
}
