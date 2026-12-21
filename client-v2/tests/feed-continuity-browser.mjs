// J10/J11: warm feeds and detail pages share one viewer cache across client navigation.
// J12/J13: discussions sort, collapse and link; partial failures stay visible and recoverable.
import assert from "node:assert/strict";
import { audit } from "./a11y.mjs";

const me = "8f5a6c1e-1b2c-4d3e-8f90-123456789a10";
const other = "8f5a6c1e-1b2c-4d3e-8f90-123456789a11";
const reply = (json, status, site) => ({
  status,
  json,
  headers: { "Access-Control-Allow-Origin": site },
});
function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}
async function withMember(browser, site, origin, handle, localId) {
  const account = {
    localId,
    email: localId + "@example.invalid",
    emailVerified: true,
    lastLoginAt: "1797800000000",
    createdAt: "1797800000000",
  };
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const calls = [];
  await ctx.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin === site) return route.continue();
    const send = (json, status = 200) =>
      route.fulfill(reply(json, status, site));
    if (url.hostname === "identitytoolkit.googleapis.com") {
      const op = url.pathname.split(":").pop();
      if (op === "signInWithPassword")
        return send({
          ...account,
          idToken: "synthetic-local-session",
          refreshToken: "local-placeholder",
          expiresIn: "3600",
        });
      if (op === "lookup") return send({ users: [account] });
    }
    if (url.origin !== origin) return route.abort();
    const call = {
      m: req.method(),
      path: url.pathname,
      auth: req.headers().authorization ?? null,
      body: req.postDataJSON?.() ?? null,
    };
    calls.push(call);
    if (/\/(suggested|similar|top-reputation)$/.test(url.pathname))
      return send([]);
    if (url.pathname.startsWith("/api/notifications")) return send([]);
    if (call.auth && call.auth !== "Bearer synthetic-local-session")
      return send({}, 401);
    if (url.pathname === "/api/users" && call.auth)
      return send({ id: localId });
    if (url.pathname === "/api/profiles" && call.auth)
      return send({
        id: me,
        email: account.email,
        isOnboarded: true,
        isBanned: false,
      });
    return handle(call, send);
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  async function signIn(returnTo) {
    await page.goto(site + "/login?returnTo=" + encodeURIComponent(returnTo));
    await page.getByLabel("Email address").fill(account.email);
    await page.getByLabel("Password").fill("local-only");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(site + returnTo);
  }
  return { ctx, page, calls, errors, signIn };
}

export async function continuityFlow(browser, site, origin, id) {
  const pid = (n) => id.slice(0, -2) + "b" + n;
  const ids = [id, pid(1), pid(2), pid(3), pid(4), pid(5)];
  const tags = Array.from({ length: 7 }, (_, i) => ({
    englishName: "Topic " + i,
    arabicName: "موضوع " + i,
  }));
  const state = { p0Up: 39, p0Voted: false, applied: false, jobUp: 0 };
  // The API's thread for the first post. Like the API, a reply it accepted is in every later
  // read (#413 L6: a stateless thread made the follow-up read hide the accepted reply).
  const thread = [
    {
      id: id.slice(0, -1) + "7",
      postId: id,
      authorId: other,
      content: "Test a water-based finish on the underside first.",
      replies: [
        {
          id: id.slice(0, -1) + "8",
          postId: id,
          authorId: other,
          content: "How long should I let it cure?",
          replies: [],
        },
      ],
    },
  ];
  const threadSize = () =>
    thread.reduce((n, row) => n + 1 + row.replies.length, 0);
  const gates = { posts: deferred(), jobs: deferred() };
  const now = Date.now();
  const post = (i) => ({
    id: ids[i],
    title: [
      "What finish brings out the grain in oak?",
      "How do I keep oak shelves from sagging?",
      "My own question about walnut",
      "Which glue for outdoor teak?",
      "How long should oil cure?",
      "Can I stain over wax?",
    ][i],
    content:
      "Long enough body text so that every card takes real space in the list, with details.",
    author: {
      id: i === 2 ? me : other,
      userId: "hidden-identity",
      firstName: "Nour",
      lastName: "Test",
      username: "nour_t",
    },
    createdAt: new Date(now - (i + 2) * 3600_000).toISOString(),
    lastModified: new Date(
      now - (i === 0 ? 1 : i + 2) * 3600_000,
    ).toISOString(),
    upvotes: i === 0 ? state.p0Up : 3,
    downvotes: i === 0 ? 1 : 0,
    comments: i === 0 ? threadSize() : 0,
    isUpvoted: i === 0 && state.p0Voted,
    isDownvoted: false,
    tags: i === 0 ? tags : [],
    medias: [],
  });
  const job = (n) => ({
    id: n === 0 ? id : id.slice(0, -2) + "c" + n,
    title: n === 0 ? "Build oak bookshelves" : "Job number " + n,
    content:
      "Two oak units, each ninety centimetres wide, with materials, finishing and installation included.",
    author: { id: other, firstName: "Amr", lastName: "Salem" },
    createdAt: new Date(now - 3600_000).toISOString(),
    budget: 850,
    area: "Maadi, Cairo",
    isAppliedFor: n === 0 && state.applied,
    isUpvoted: n === 0 && state.jobUp > 0,
    upvotes: n === 0 ? state.jobUp : 0,
    downvotes: 0,
    comments: 0,
  });
  const run = await withMember(
    browser,
    site,
    origin,
    async (c, send) => {
      if (c.path === "/api/posts/feed") {
        if (c.body.page === 1)
          return send({
            posts: [post(0), post(1), post(2)],
            pageInfo: { hasNextPage: true, endCursor: 1, nextIdCursor: ids[2] },
          });
        if (c.body.page === 2) {
          await gates.posts.promise;
          // The deleted question and a duplicate come back in the late page.
          return send({
            posts: [post(3), post(2), post(1), post(4)],
            pageInfo: { hasNextPage: true, endCursor: 2, nextIdCursor: ids[4] },
          });
        }
        return send({
          posts: [post(2), post(5)],
          pageInfo: { hasNextPage: false },
        });
      }
      if (c.path === "/api/jobpostings/feed") {
        if (c.body.page === 1)
          return send({
            jobPostings: [job(0), job(1), job(2)],
            pageInfo: { hasNextPage: true, endCursor: 1, nextIdCursor: id },
          });
        await gates.jobs.promise;
        return send({
          jobPostings: [job(3), job(0)],
          pageInfo: { hasNextPage: false },
        });
      }
      if (c.path === `/api/posts/${id}` && c.m === "GET") return send(post(0));
      if (c.path === `/api/posts/${id}/comments`) return send(thread);
      if (c.path === `/api/posts/${id}/upvote`) {
        state.p0Up = 40;
        state.p0Voted = true;
        return send(post(0));
      }
      if (c.path === `/api/posts/${ids[1]}/upvote`) return send({}, 409);
      if (c.path === `/api/posts/${ids[2]}` && c.m === "DELETE")
        return send({}, 204);
      if (c.path === "/api/comments" && c.m === "POST") {
        const saved = {
          id: id.slice(0, -1) + "9",
          postId: id,
          authorId: me,
          author: { id: me, firstName: "Me", lastName: "Member" },
          content: c.body.content,
          createdAt: new Date().toISOString(),
          upvotes: 0,
          downvotes: 0,
        };
        thread.push({ ...saved, replies: [] });
        return send(saved, 201);
      }
      if (c.path === `/api/jobpostings/${id}` && c.m === "GET")
        return send(job(0));
      if (c.path === `/api/jobpostings/${id}/apply`) {
        state.applied = true;
        return send({}, 201);
      }
      if (c.path === `/api/jobpostings/${id}/upvote`) {
        state.jobUp = 1;
        return send(job(0));
      }
      if (c.path === `/api/jobPostings/${id}/comments`) return send([]);
      // Every listed post and job is public: its anonymous comment read (the visibility proof
      // that restored and job rows wait for, #413 K5) answers like the API's.
      if (/^\/api\/(posts|jobPostings)\/[^/]+\/comments$/.test(c.path))
        return send([]);
      return send({}, 404);
    },
    "w10-user",
  );
  const { page, calls, errors, ctx } = run;
  const answer = "Thanks, oil it is.";
  // This viewer's own thread reads (anonymous visibility reads use the same path).
  const threadReads = () =>
    calls.filter(
      (c) => c.m === "GET" && c.auth && c.path === `/api/posts/${id}/comments`,
    ).length;
  // #413 L6: the accepted reply is server state. After the next thread read of this viewer
  // has answered, the row and the count must be shown and stay shown, not merely flash
  // between the reply and that read.
  async function settledReply(readsBefore) {
    for (let i = 0; i < 200 && threadReads() <= readsBefore; i++)
      await page.waitForTimeout(50);
    assert.ok(threadReads() > readsBefore, "no thread read after the reply");
    const row = page.getByText(answer, { exact: true });
    const count = page.getByRole("link", { name: "3 replies" });
    await row.waitFor();
    await count.first().waitFor();
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(100);
      assert.equal(await row.count(), 1, "settled reply row");
      assert.ok(await count.count(), "settled reply count");
    }
  }
  try {
    // Short enough that two cards overflow, so the end of the list starts off screen.
    await page.setViewportSize({ width: 1280, height: 420 });
    await run.signIn("/home");
    const cards = page.locator("article").filter({ has: page.locator("h2") });
    const titles = () => cards.locator("h2").allInnerTexts();
    await page.getByRole("link", { name: post(2).title }).waitFor();
    // J11: shared card — author link, handle, edited time, every topic, owner tools only on own post.
    const first = cards.first();
    assert.equal(
      await first.getByRole("link", { name: "Nour Test" }).getAttribute("href"),
      "/profile/" + other,
    );
    await first.getByText("@nour_t").waitFor();
    await first.getByText(/edited/).waitFor();
    assert.equal(await first.locator(".chip").count(), 7);
    assert.ok(await first.locator("time[datetime]").count());
    assert.equal(await first.getByRole("link", { name: "Edit" }).count(), 0);
    const mine = cards.nth(2);
    assert.equal(
      await mine.getByRole("link", { name: "Edit" }).getAttribute("href"),
      `/posts/${ids[2]}/edit`,
    );
    // Owner delete in place; it must never come back from a later page.
    await mine.getByRole("button", { name: "Delete", exact: true }).click();
    await audit(page);
    await mine.getByRole("button", { name: "Delete permanently" }).click();
    await page
      .getByRole("link", { name: post(2).title })
      .waitFor({ state: "detached" });
    // Conflicting vote result rolls back.
    await cards
      .nth(1)
      .getByRole("button", { name: "Upvote, 3 net votes" })
      .click();
    await page.getByText("This changed somewhere else").waitFor();
    assert.equal(
      await cards
        .nth(1)
        .getByRole("button", { name: "Upvote, 3 net votes" })
        .getAttribute("aria-pressed"),
      "false",
    );
    // J10: automatic paging — reaching the end requests page 2 with the page 1 cursor.
    const feedCalls = () => calls.filter((c) => c.path === "/api/posts/feed");
    // No button was pressed: reaching the end of the list (it shrank after the delete, or
    // by scrolling) loads the next page on its own, exactly once.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    for (let i = 0; i < 50 && feedCalls().length < 2; i++)
      await page.waitForTimeout(100);
    assert.deepEqual(feedCalls()[1].body, {
      pageSize: 10,
      page: 2,
      after: 1,
      lastIdCursor: ids[2],
    });
    await page.waitForTimeout(300);
    assert.equal(feedCalls().length, 2, "one append in flight");
    const y = await page.evaluate(() => window.scrollY);
    assert.ok(y > 0);
    // Leave while the append is held, vote and reply on the detail page, then release it.
    // A DOM click keeps the reader's position (a pointer click would scroll the link into view).
    await page
      .getByRole("link", { name: post(0).title })
      .evaluate((a) => a.click());
    await page.waitForURL(site + "/feed/" + id);
    await page.getByRole("button", { name: "Upvote, 38 net votes" }).click();
    await page.getByRole("button", { name: "Upvote, 39 net votes" }).waitFor();
    await page.getByRole("link", { name: "2 replies" }).waitFor();
    await page.getByLabel("Your reply").fill(answer);
    const beforeReply = threadReads();
    await page.getByRole("button", { name: "Post reply" }).click();
    await settledReply(beforeReply);
    gates.posts.resolve();
    await page.waitForTimeout(300);
    await page.goBack();
    await page.waitForURL(site + "/home");
    await page.getByRole("link", { name: post(4).title }).waitFor();
    assert.deepEqual(await titles(), [
      post(0).title,
      post(1).title,
      post(3).title,
      post(4).title,
    ]);
    const p0 = cards.first();
    assert.equal(
      await p0
        .getByRole("button", { name: "Upvote, 39 net votes" })
        .getAttribute("aria-pressed"),
      "true",
    );
    await p0.getByRole("link", { name: "3 replies" }).waitFor();
    // The warm list puts the reader back where they left it.
    await page.waitForFunction((at) => Math.abs(window.scrollY - at) <= 5, y);
    assert.equal(feedCalls().length, 2, "warm feed is not refetched");
    // The retained cursor continues (the button, or reaching the end as here, loads it); a
    // late copy of the deleted question stays deleted.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.getByText("You’re all caught up.").waitFor();
    assert.deepEqual(feedCalls()[2].body, {
      pageSize: 10,
      page: 3,
      after: 2,
      lastIdCursor: ids[4],
    });
    assert.deepEqual(await titles(), [
      post(0).title,
      post(1).title,
      post(3).title,
      post(4).title,
      post(5).title,
    ]);
    // History-aware Back from a detail page returns to the list it came from. The reply is
    // still there on the warm detail page once its thread is read again (#413 L6).
    let reads = threadReads();
    await page.getByRole("link", { name: post(0).title }).click();
    await page.waitForURL(site + "/feed/" + id);
    await settledReply(reads);
    await page.getByRole("link", { name: "Back to feed" }).click();
    await page.waitForURL(site + "/home");
    await page.getByRole("link", { name: post(5).title }).waitFor();
    await cards.first().getByRole("link", { name: "3 replies" }).waitFor();
    // L6: after Back and Forward to the discussion, and after a refresh of it, the settled
    // row and count come from the server's thread, which now holds the reply.
    reads = threadReads();
    await page.goForward();
    await page.waitForURL(site + "/feed/" + id);
    await settledReply(reads);
    reads = threadReads();
    await page.reload();
    await settledReply(reads);
    assert.equal(
      calls.filter((c) => c.m === "POST" && c.path === "/api/comments").length,
      1,
      "the reply was sent once",
    );
    console.log(
      "PASS J10 post feed: auto paging, held append across detail writes and Back, cursor, scroll, no duplicates or resurrection, rollback; J11 shared card; L6 settled reply row and count after the re-read, Back, Forward and refresh",
    );

    // Jobs: an append held while applying and voting on the detail page.
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .first()
      .getByRole("link", { name: "Jobs", exact: true })
      .click();
    await page.waitForURL(site + "/jobs");
    await page
      .getByRole("link", { name: "Job number 2", exact: true })
      .waitFor();
    const jobCalls = () =>
      calls.filter((c) => c.path === "/api/jobpostings/feed");
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    for (let i = 0; i < 50 && jobCalls().length < 2; i++)
      await page.waitForTimeout(100);
    assert.equal(jobCalls().length, 2, "jobs page automatically");
    await page
      .getByRole("link", { name: "Build oak bookshelves", exact: true })
      .click();
    await page.waitForURL(site + "/jobs/" + id);
    // J11: hirer byline links to the profile; share on job detail; no owner tools for a non-owner.
    assert.equal(
      await page
        .locator("article")
        .first()
        .getByRole("link", { name: "Amr Salem" })
        .getAttribute("href"),
      "/profile/8f5a6c1e-1b2c-4d3e-8f90-123456789abc",
    );
    await page.getByRole("button", { name: "Share" }).first().waitFor();
    assert.equal(await page.getByRole("button", { name: "Delete" }).count(), 0);
    await page.getByRole("button", { name: "Upvote job, 0 net votes" }).click();
    await page
      .getByRole("button", { name: "Upvote job, 1 net votes" })
      .waitFor();
    await page.getByRole("button", { name: "Apply for this job" }).click();
    await page.getByLabel("Your price (USD)").fill("800");
    await page.getByRole("button", { name: "Send application" }).click();
    await page.getByText("You applied for this job.").first().waitFor();
    gates.jobs.resolve();
    await page.waitForTimeout(300);
    await page.goBack();
    await page.waitForURL(site + "/jobs");
    await page
      .getByRole("link", { name: "Job number 3", exact: true })
      .waitFor();
    const jobTitles = await page.locator("article h2").allInnerTexts();
    assert.deepEqual(jobTitles, [
      "Build oak bookshelves",
      "Job number 1",
      "Job number 2",
      "Job number 3",
    ]);
    const j0 = page.locator("article").first();
    await j0.getByText("You applied for this job.").waitFor();
    assert.equal(
      await j0
        .getByRole("button", { name: "Upvote job, 1 net votes" })
        .getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(jobCalls().length, 2);
    await audit(page);
    // Direct entry: Back falls back to the list instead of leaving the site.
    const direct = await ctx.newPage();
    await direct.goto(site + "/posts/" + id);
    const back = direct.getByRole("link", { name: "Back", exact: true });
    assert.equal(await back.getAttribute("href"), "/home");
    await back.click();
    await direct.waitForURL(site + "/home");
    await direct.close();
    console.log(
      "PASS J10 jobs feed: held append across apply and vote, synchronized status; J11 share, role gates and direct-entry Back",
    );
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
}

// J11: post and job search results use the shared cards and the same viewer cache.
export async function searchFlow(browser, site, origin, id) {
  const mine = id.slice(0, -2) + "d1";
  const myJob = id.slice(0, -2) + "d2";
  const now = Date.now();
  const tags = Array.from({ length: 7 }, (_, i) => ({
    englishName: "Topic " + i,
    arabicName: "موضوع " + i,
  }));
  const state = { up: false, jobUp: false, deleted: 0 };
  const post = (n) => ({
    id: n === 0 ? id : mine,
    title:
      n === 0
        ? "What finish brings out the grain in oak?"
        : "My own oak question",
    content: "Long enough body text so that every card takes real space.",
    author:
      n === 0
        ? {
            id: other,
            userId: "hidden-identity",
            firstName: "Nour",
            lastName: "Test",
            username: "nour_t",
          }
        : { id: me, firstName: "Me", lastName: "Member" },
    createdAt: new Date(now - 5 * 3600_000).toISOString(),
    lastModified: new Date(now - (n === 0 ? 1 : 5) * 3600_000).toISOString(),
    upvotes: n === 0 ? 39 + Number(state.up) : 2,
    downvotes: n === 0 ? 1 : 0,
    comments: n === 0 ? 2 : 0,
    isUpvoted: n === 0 && state.up,
    isDownvoted: false,
    tags: n === 0 ? tags : [],
    medias: [],
  });
  const job = (n) => ({
    id: n === 0 ? id : myJob,
    title: n === 0 ? "Build oak bookshelves" : "My oak cabinet job",
    content: "Two oak units with materials, finishing and installation.",
    author:
      n === 0
        ? { id: other, firstName: "Amr", lastName: "Salem", username: "amr" }
        : { id: me, firstName: "Me", lastName: "Member" },
    createdAt: new Date(now - 3600_000).toISOString(),
    budget: 850,
    area: "Maadi, Cairo",
    isAppliedFor: false,
    isUpvoted: n === 0 && state.jobUp,
    upvotes: n === 0 ? Number(state.jobUp) : 0,
    downvotes: 0,
    comments: n === 0 ? 3 : 0,
    tags: n === 0 ? tags.slice(0, 6) : [],
  });
  const run = await withMember(
    browser,
    site,
    origin,
    async (c, send) => {
      // A deleted result still comes back from the search index; it must stay deleted.
      if (c.path === "/api/search/posts") return send([post(0), post(1)]);
      if (c.path === "/api/search/jobs") return send([job(0), job(1)]);
      if (c.path === `/api/posts/${id}` && c.m === "GET") return send(post(0));
      if (c.path === `/api/posts/${id}/comments`) return send([]);
      if (c.path === `/api/posts/${id}/upvote`) {
        state.up = true;
        return send(post(0));
      }
      if (c.path === `/api/posts/${mine}` && c.m === "DELETE") {
        state.deleted++;
        return send({}, 204);
      }
      if (c.path === `/api/jobpostings/${id}/upvote`) {
        state.jobUp = true;
        return send(job(0));
      }
      if (c.path === `/api/jobpostings/${id}` && c.m === "GET")
        return send(job(0));
      if (c.path === `/api/jobPostings/${id}/comments`) return send([]);
      // Job search is broader than public visibility, so each card is proven (#413 K5).
      if (c.path === `/api/jobPostings/${myJob}/comments`) return send([]);
      return send({}, 404);
    },
    "w11-user",
  );
  const { page, errors, ctx } = run;
  try {
    await run.signIn("/search/p?query=oak");
    const card = (title) =>
      page
        .locator("article")
        .filter({ has: page.getByRole("heading", { name: title }) });
    const theirs = card(post(0).title);
    await theirs.waitFor();
    await page.getByText("2 results for").waitFor();
    // Author link, handle, created and edited times, every topic, share and discussion link.
    assert.equal(
      await theirs
        .getByRole("link", { name: "Nour Test" })
        .getAttribute("href"),
      "/profile/" + other,
    );
    await theirs.getByText("@nour_t").waitFor();
    await theirs.getByText(/edited/).waitFor();
    assert.ok((await theirs.locator("time[datetime]").count()) >= 2);
    assert.equal(await theirs.locator(".chip").count(), 7);
    await theirs.getByRole("button", { name: "Share" }).waitFor();
    assert.equal(
      await theirs
        .getByRole("link", { name: "2 replies" })
        .getAttribute("href"),
      `/posts/${id}#replies`,
    );
    assert.equal(
      await theirs
        .getByRole("link", { name: post(0).title })
        .getAttribute("href"),
      "/posts/" + id,
    );
    // Owner controls only on the viewer's own result.
    assert.equal(await theirs.getByRole("link", { name: "Edit" }).count(), 0);
    assert.equal(
      await theirs.getByRole("button", { name: "Delete", exact: true }).count(),
      0,
    );
    const own = card(post(1).title);
    assert.equal(
      await own.getByRole("link", { name: "Edit" }).getAttribute("href"),
      `/posts/${mine}/edit`,
    );
    // Inline vote.
    await theirs.getByRole("button", { name: "Upvote, 38 net votes" }).click();
    const voted = theirs.getByRole("button", { name: "Upvote, 39 net votes" });
    await voted.waitFor();
    assert.equal(await voted.getAttribute("aria-pressed"), "true");
    // Owner delete in place.
    await own.getByRole("button", { name: "Delete", exact: true }).click();
    await own.getByRole("button", { name: "Delete permanently" }).click();
    await own.waitFor({ state: "detached" });
    assert.equal(state.deleted, 1);
    await page.getByText("1 result for").waitFor();
    await audit(page);
    // To the discussion and back through history: the search, the vote and the deletion hold.
    await theirs.getByRole("link", { name: post(0).title }).click();
    await page.waitForURL(site + "/posts/" + id);
    const detail = page.getByRole("button", { name: "Upvote, 39 net votes" });
    await detail.waitFor();
    assert.equal(await detail.getAttribute("aria-pressed"), "true");
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await page.waitForURL(site + "/search/p?query=oak");
    await card(post(0).title)
      .getByRole("button", { name: "Upvote, 39 net votes" })
      .waitFor();
    await page.getByText("1 result for").waitFor();
    assert.equal(await card(post(1).title).count(), 0, "no resurrection");
    // Jobs: the shared job card with hirer byline, topics, votes, questions and owner tools.
    await page
      .getByRole("navigation", { name: "Search in" })
      .getByRole("link", { name: "Jobs", exact: true })
      .click();
    await page.waitForURL(site + "/search/jobs?query=oak");
    const theirJob = card(job(0).title);
    await theirJob.waitFor();
    assert.equal(
      await theirJob
        .getByRole("link", { name: "Amr Salem" })
        .getAttribute("href"),
      "/profile/" + other,
    );
    await theirJob.getByText(/Hirer/).first().waitFor();
    await theirJob.getByText("@amr").waitFor();
    assert.ok(await theirJob.locator("time[datetime]").count());
    assert.equal(await theirJob.locator(".chip").count(), 6);
    await theirJob.getByRole("button", { name: "Share" }).waitFor();
    assert.equal(
      await theirJob
        .getByRole("link", { name: "3 questions" })
        .getAttribute("href"),
      `/job/${id}#questions`,
    );
    assert.equal(await theirJob.getByRole("link", { name: "Edit" }).count(), 0);
    const ownJob = card(job(1).title);
    assert.equal(
      await ownJob.getByRole("link", { name: "Edit" }).getAttribute("href"),
      `/job-postings/${myJob}/edit`,
    );
    await ownJob.getByRole("button", { name: "Delete", exact: true }).waitFor();
    await theirJob
      .getByRole("button", { name: "Upvote job, 0 net votes" })
      .click();
    await theirJob
      .getByRole("button", { name: "Upvote job, 1 net votes", pressed: true })
      .waitFor();
    // History-aware Back from the job's discussion returns to the job search.
    await theirJob.getByRole("link", { name: "3 questions" }).click();
    await page.waitForURL(site + `/job/${id}#questions`);
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await page.waitForURL(site + "/search/jobs?query=oak");
    await card(job(0).title)
      .getByRole("button", { name: "Upvote job, 1 net votes", pressed: true })
      .waitFor();
    console.log(
      "PASS J11 search results: shared post and job cards with owner and non-owner controls, votes, discussion links and counts, topics, author, times, share, in-place delete and history Back",
    );
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
}

export async function discussionFlow(browser, site, origin, id) {
  const root = id.slice(0, -1) + "7";
  const child = id.slice(0, -1) + "8";
  const late = id.slice(0, -1) + "6";
  const state = {
    postRead: 503,
    thread: 200,
    reread: 200,
    deleteCode: "account_verification_required",
  };
  const at = (h) => new Date(Date.now() - h * 3600_000).toISOString();
  const author = (first, extra = {}) => ({
    id: other,
    userId: "hidden-identity",
    firstName: first,
    lastName: "Writer",
    username: first.toLowerCase(),
    ...extra,
  });
  const thread = [
    {
      id: root,
      postId: id,
      authorId: other,
      author: author("Dina"),
      content: "Test a water-based finish on the underside first.",
      createdAt: at(30),
      upvotes: 1,
      downvotes: 0,
      replies: [
        {
          id: child,
          postId: id,
          authorId: me,
          author: author("Me", { id: me }),
          content: "How long should I let it cure?",
          createdAt: at(20),
          upvotes: 0,
          downvotes: 0,
          replies: [],
        },
      ],
    },
    {
      id: late,
      postId: id,
      authorId: other,
      author: author("Omar"),
      content: "Only in the browser: posted after the page rendered.",
      createdAt: at(1),
      upvotes: 5,
      downvotes: 0,
      replies: [],
    },
  ];
  const run = await withMember(
    browser,
    site,
    origin,
    async (c, send) => {
      if (c.path === `/api/posts/${id}` && c.m === "GET")
        return state.postRead === 200
          ? send({
              id,
              title: "What finish brings out the grain in oak?",
              content: "Natural finish please.",
              author: { id: other },
              upvotes: 39,
              downvotes: 1,
              comments: 3,
            })
          : send({}, state.postRead);
      if (c.path === `/api/posts/${id}/comments`) {
        if (state.thread !== 200) return send({}, state.thread);
        return send(thread);
      }
      if (c.path === "/api/comments" && c.m === "POST") {
        state.thread = state.reread;
        return send(
          {
            id: id.slice(0, -1) + "4",
            postId: id,
            authorId: me,
            author: author("Me", { id: me }),
            content: c.body.content,
            createdAt: new Date().toISOString(),
            upvotes: 0,
            downvotes: 0,
          },
          201,
        );
      }
      if (c.path === `/api/comments/${child}` && c.m === "PATCH")
        return send(
          {
            title: "Validation Failed",
            errors: { Content: ["Remove the link."] },
          },
          400,
        );
      if (c.path === `/api/comments/${child}` && c.m === "DELETE")
        return send({ status: 401, code: state.deleteCode }, 401);
      if (c.path === `/api/jobpostings/${id}` && c.m === "GET")
        return send({
          id,
          title: "Build oak bookshelves",
          content: "Two oak units.",
          author: { id: other, firstName: "Amr", lastName: "Salem" },
          budget: 850,
          area: "Maadi, Cairo",
          upvotes: 0,
          downvotes: 0,
          comments: 1,
        });
      if (c.path === `/api/jobPostings/${id}/comments`)
        return send([
          {
            id: late,
            jobPostingId: id,
            authorId: other,
            author: author("Omar"),
            content: "Is the wood included in the budget?",
            createdAt: at(2),
            upvotes: 0,
            downvotes: 0,
            replies: [],
          },
        ]);
      return send({}, 404);
    },
    "w12-user",
  );
  const { page, ctx, errors, calls } = run;
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: site,
  });
  try {
    await run.signIn("/posts/" + id);
    // J13: the member's failed read is reported with a retry, never as a guest sign-in link.
    await page.getByText("Your vote and owner tools could not load.").waitFor();
    assert.equal(
      await page.getByRole("link", { name: /Sign in to vote, 38/ }).count(),
      0,
    );
    state.postRead = 200;
    await page
      .locator("#question")
      .getByRole("button", { name: "Try again" })
      .click();
    await page.getByRole("button", { name: "Upvote, 38 net votes" }).waitFor();
    // J13: a row missing from the server render appears once this viewer's read proves it.
    await page.getByText("Only in the browser").waitFor();
    // J12: attribution, handle and exact time per comment.
    const rootCard = page.locator("#comment-" + root);
    assert.equal(
      await rootCard
        .getByRole("link", { name: "Dina Writer" })
        .first()
        .getAttribute("href"),
      "/profile/" + other,
    );
    await rootCard.getByText("@dina").first().waitFor();
    assert.ok(await rootCard.locator("time[datetime]").count());
    // J12: four sorts over the roots.
    const order = () =>
      page
        .locator(
          "section[aria-labelledby=replies] article[id^=comment-]:not(.eb-nested)",
        )
        .evaluateAll((nodes) => nodes.map((n) => n.id.replace("comment-", "")));
    assert.deepEqual(await order(), [root, late]);
    await page.getByRole("button", { name: "Newest" }).click();
    assert.deepEqual(await order(), [late, root]);
    await page.getByRole("button", { name: "Most upvoted" }).click();
    assert.deepEqual(await order(), [late, root]);
    await page.getByRole("button", { name: "Most replies" }).click();
    assert.deepEqual(await order(), [root, late]);
    assert.equal(
      await page
        .getByRole("button", { name: "Most replies" })
        .getAttribute("aria-pressed"),
      "true",
    );
    // J12: accessible collapse, then a fragment reveals and focuses the hidden reply.
    const toggle = rootCard.getByRole("button", { name: "Hide 1 reply" });
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    await toggle.click();
    const show = rootCard.getByRole("button", { name: "Show 1 reply" });
    assert.equal(await show.getAttribute("aria-expanded"), "false");
    assert.equal(await page.locator("#comment-" + child).isVisible(), false);
    await page.evaluate((target) => {
      location.hash = "comment-" + target;
    }, child);
    await page.waitForFunction(
      (target) => document.activeElement?.id === "comment-" + target,
      child,
    );
    assert.equal(await page.locator("#comment-" + child).isVisible(), true);
    // J12: copy a permalink to the comment.
    await rootCard.getByRole("button", { name: "Copy link" }).first().click();
    await rootCard.getByText("Link copied").first().waitFor();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      `${site}/posts/${id}#comment-${root}`,
    );
    await audit(page);
    // J13: field errors from the API land in the editor.
    const mine = page.locator("#comment-" + child);
    await mine.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("Edit comment").fill("See https://example.invalid");
    await page.getByRole("button", { name: "Save comment" }).click();
    await page.getByText("Remove the link.").waitFor();
    await mine.getByRole("button", { name: "Cancel" }).click();
    // J16: dirty edits ask before they are discarded.
    await mine.getByRole("button", { name: "Discard changes" }).click();
    // J13: verification-required 401 is not an expired session.
    await mine.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByRole("button", { name: "Delete comment" }).click();
    await page
      .getByText(
        "Your account needs verification before you can delete. Contact support.",
      )
      .waitFor();
    state.deleteCode = "other";
    await page.getByRole("button", { name: "Delete comment" }).click();
    await page.getByText("Your session has expired. Sign in again.").waitFor();
    // J13: a write is shown from its reply even when the follow-up read fails.
    state.reread = 503;
    await page.getByLabel("Your reply").last().fill("Three coats, sanded.");
    await page.getByRole("button", { name: "Post reply" }).last().click();
    await page.getByText("Three coats, sanded.").waitFor();
    await page.getByText(/Showing what you already loaded/).waitFor();
    assert.equal(await page.getByText("Three coats, sanded.").count(), 1);
    // J12 alias route: a direct fragment load focuses the target.
    state.thread = 200;
    await page.goto(`${site}/feed/${id}#comment-${child}`);
    await page.waitForFunction(
      (target) => document.activeElement?.id === "comment-" + target,
      child,
    );
    // J13 with #413 L2: the thread read is the API's public-visibility read, so its 404 is a
    // newer definitive absence: it withholds the post's body and title, not only the thread.
    // A 404 for the post itself does too.
    state.thread = 404;
    await page.goto(site + "/posts/" + id);
    await page.getByText("This post no longer exists.").first().waitFor();
    await page.waitForFunction(
      () => document.title === "Post unavailable · ExpertBridge",
    );
    assert.equal(await page.getByText("Test a water-based finish").count(), 0);
    assert.equal(
      await page
        .getByRole("heading", { name: /What finish brings out/ })
        .count(),
      0,
    );
    state.postRead = 404;
    await page.goto(site + "/posts/" + id);
    await page.getByRole("heading", { name: "Post unavailable" }).waitFor();
    assert.equal(await page.getByText("Test a water-based finish").count(), 0);
    // Jobs: the questions thread uses the same controls; browser-proven rows appear.
    await page.goto(site + "/job/" + id);
    await page.getByText("Is the wood included in the budget?").waitFor();
    await page
      .locator("section[aria-labelledby=questions]")
      .getByRole("link", { name: "Omar Writer" })
      .first()
      .waitFor();
    assert.ok(calls.some((c) => c.path === `/api/jobPostings/${id}/comments`));
    console.log(
      "PASS J12 sort, collapse, attribution, times, permalinks and fragment reveal on posts and jobs; J13 retryable snapshots, recovered rows, field errors, verification 401, reconciled writes, denial override",
    );
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
}
