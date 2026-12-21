// Legacy parity (W6): comment votes, replies to comments, owner comment edit/delete, post delete,
// job votes and discovery panels, with synthetic Firebase and API responses.
import assert from "node:assert/strict";
import { audit } from "./a11y.mjs";

const me = "8f5a6c1e-1b2c-4d3e-8f90-123456789abd";

export async function parityFlow(browser, site, origin, id) {
  const root = id.slice(0, -1) + "7";
  const reply = id.slice(0, -1) + "8";
  const other = id.slice(0, -2) + "99";
  const calls = [];
  const panels = { topStatus: 500 };
  const thread = [
    {
      id: root,
      postId: id,
      authorId: "someone-else",
      medias: [
        {
          url: "https://media.example.invalid/sample.jpg",
          type: "image/jpeg",
          name: "Finish sample",
        },
      ],
      content: "Test a water-based finish on the underside first.",
      upvotes: 4,
      downvotes: 0,
      isUpvoted: false,
      isDownvoted: false,
      replies: [
        {
          id: reply,
          postId: id,
          authorId: me,
          content: "How long should I let it cure?",
          upvotes: 0,
          downvotes: 0,
          replies: [],
        },
      ],
    },
  ];
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const account = {
    localId: "w6p-user",
    email: "parity@example.invalid",
    emailVerified: true,
    lastLoginAt: "1797800000000",
    createdAt: "1797800000000",
  };
  try {
    await ctx.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin === site) return route.continue();
      const reply_ = (json, status = 200) =>
        route.fulfill({
          status,
          json,
          headers: { "Access-Control-Allow-Origin": site },
        });
      if (url.hostname === "identitytoolkit.googleapis.com") {
        const op = url.pathname.split(":").pop();
        if (op === "signInWithPassword")
          return reply_({
            ...account,
            idToken: "synthetic-local-session",
            refreshToken: "local-placeholder",
            expiresIn: "3600",
          });
        if (op === "lookup") return reply_({ users: [account] });
      }
      if (url.origin !== origin) return route.abort();
      const auth = req.headers().authorization ?? null;
      const body = req.postDataJSON?.() ?? null;
      calls.push({
        m: req.method(),
        path: url.pathname + url.search,
        auth,
        body,
      });
      if (url.pathname === `/api/posts/${id}/similar`)
        return reply_([
          {
            postId: other,
            title: "Sealing walnut tables",
            authorName: "Dina Fathy",
          },
          { postId: id, title: "Self" },
        ]);
      if (url.pathname === `/api/jobpostings/${id}/similar`)
        return reply_([
          {
            jobPostingId: other,
            title: "Refinish a pine desk",
            authorName: "Nour Hassan",
            createdAt: new Date(Date.now() - 2 * 86400_000).toISOString(),
            area: "Zamalek",
            budget: 120,
            relevanceScore: 0.25,
          },
        ]);
      if (url.pathname === "/api/jobpostings/suggested")
        return reply_([
          {
            jobPostingId: other,
            title: "Refinish a pine desk",
            area: "Zamalek",
            budget: 120,
          },
        ]);
      if (url.pathname === "/api/posts/suggested") return reply_([]);
      if (url.pathname === "/api/profiles/suggested")
        return reply_([
          {
            id: other,
            firstName: "Omar",
            lastName: "Nabil",
            email: "omar@private.example",
            jobTitle: "Carpenter",
            reputation: 3,
          },
          { id: id.slice(0, -2) + "98", firstName: "Hidden", reputation: -2 },
          {
            id: id.slice(0, -2) + "97",
            firstName: "Laila",
            lastName: "Kamal",
            reputation: 12,
          },
        ]);
      if (url.pathname === "/api/profiles/top-reputation")
        return panels.topStatus === 200
          ? reply_([
              {
                id: id.slice(0, -2) + "96",
                firstName: "Hoda",
                lastName: "Samir",
                reputation: 1200,
              },
            ])
          : reply_({}, panels.topStatus);
      if (url.pathname === "/api/posts/feed")
        return reply_({ posts: [], pageInfo: { hasNextPage: false } });
      if (url.pathname === "/api/jobpostings/feed")
        return reply_({ jobPostings: [], pageInfo: { hasNextPage: false } });
      if (url.pathname === `/api/posts/${id}/comments` && !auth)
        return reply_(thread);
      if (url.pathname === `/api/posts/${id}` && !auth)
        return reply_({
          id,
          title: "What finish brings out the grain in oak?",
          content: "Natural finish please.",
          author: { id: me },
          upvotes: 39,
          downvotes: 1,
          comments: 2,
          medias: [
            {
              url: "https://media.example.invalid/grain.png",
              type: "image/png",
              name: "Table grain",
            },
            { url: "javascript:alert(1)", type: "image/png", name: "Bad" },
          ],
        });
      // Like the API, comment reads are anonymous; a listed job is public, so its read (the
      // visibility proof every job card waits for, #413 K5) answers.
      if (
        !auth &&
        url.pathname.startsWith("/api/jobPostings/") &&
        url.pathname.endsWith("/comments")
      )
        return reply_([]);
      if (auth !== "Bearer synthetic-local-session") return reply_({}, 401);
      if (url.pathname === "/api/profiles")
        return reply_({
          id: me,
          email: account.email,
          isOnboarded: true,
          isBanned: false,
        });
      if (url.pathname === "/api/users") return reply_({ id: "u" });
      if (url.pathname === `/api/posts/${id}` && req.method() === "GET")
        return reply_({
          id,
          title: "What finish brings out the grain in oak?",
          content: "Natural finish please.",
          author: { id: me, firstName: "Amr", lastName: "Salem" },
          upvotes: 39,
          downvotes: 1,
          comments: 2,
          createdAt: new Date().toISOString(),
        });
      if (url.pathname === `/api/posts/${id}` && req.method() === "DELETE")
        return route.fulfill({
          status: 204,
          headers: { "Access-Control-Allow-Origin": site },
        });
      if (url.pathname === `/api/posts/${id}/comments`) return reply_(thread);
      if (url.pathname === `/api/comments/${root}/upvote`) {
        Object.assign(thread[0], { upvotes: 5, isUpvoted: true });
        return reply_(thread[0]);
      }
      if (url.pathname === "/api/comments" && req.method() === "POST") {
        const row = {
          id: id.slice(0, -1) + "9",
          postId: id,
          authorId: me,
          content: body.content,
          upvotes: 0,
          downvotes: 0,
          replies: [],
        };
        thread[0].replies.push(row);
        return reply_(row, 201);
      }
      if (
        url.pathname === `/api/comments/${reply}` &&
        req.method() === "PATCH"
      ) {
        thread[0].replies[0].content = body.content;
        return reply_(thread[0].replies[0]);
      }
      if (
        url.pathname === `/api/comments/${reply}` &&
        req.method() === "DELETE"
      ) {
        thread[0].replies.shift();
        return route.fulfill({
          status: 204,
          headers: { "Access-Control-Allow-Origin": site },
        });
      }
      if (url.pathname === `/api/jobpostings/${id}` && req.method() === "GET")
        return reply_({
          id,
          title: "Build oak bookshelves",
          content: "Two oak units.",
          author: {
            id: "8f5a6c1e-1b2c-4d3e-8f90-123456789abc",
            firstName: "Amr",
            lastName: "Salem",
          },
          budget: 850,
          area: "Maadi, Cairo",
          upvotes: 0,
          downvotes: 0,
          isUpvoted: false,
          comments: 0,
        });
      if (url.pathname === `/api/jobpostings/${id}/downvote`)
        return reply_({
          id,
          title: "Build oak bookshelves",
          content: "Two oak units.",
          author: { id: "8f5a6c1e-1b2c-4d3e-8f90-123456789abc" },
          budget: 850,
          area: "Maadi, Cairo",
          upvotes: 0,
          downvotes: 1,
          isDownvoted: true,
          comments: 0,
        });
      if (
        url.pathname.startsWith("/api/jobPostings/") &&
        url.pathname.endsWith("/comments")
      )
        return reply_([]);
      if (
        url.pathname === "/api/jobs" ||
        url.pathname === "/api/jobs/offers" ||
        url.pathname === "/api/jobs/offers/received"
      )
        return reply_([]);
      return reply_({}, 404);
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));

    // Guest: public net votes per comment link to sign-in at the comment anchor; similar posts exclude self.
    await page.goto(site + "/posts/" + id);
    const guestVote = page
      .getByRole("link", { name: "Sign in to vote, 0 net votes" })
      .first();
    await guestVote.waitFor();
    assert.match(
      await guestVote.getAttribute("href"),
      /returnTo=%2Fposts%2F[0-9a-f-]+%23comment-/,
    );
    await page.getByRole("link", { name: "Sealing walnut tables" }).waitFor();
    // Post and comment media render from signed https URLs in the browser only; unsafe URLs are dropped.
    await page
      .getByRole("img", { name: "Table grain" })
      .waitFor({ state: "attached" });
    await page
      .getByRole("img", { name: "Finish sample" })
      .waitFor({ state: "attached" });
    assert.equal(await page.getByRole("img", { name: "Bad" }).count(), 0);
    assert.equal(await page.getByRole("link", { name: "Self" }).count(), 0);

    // Member: vote, reply to a comment, edit and delete own reply.
    await page.goto(
      site + "/login?returnTo=" + encodeURIComponent("/posts/" + id),
    );
    await page.getByLabel("Email address").fill(account.email);
    await page.getByLabel("Password").fill("local-only");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(site + "/posts/" + id);
    const rootVote = page.getByRole("button", {
      name: "Upvote comment, 4 net votes",
    });
    await rootVote.click();
    await page
      .getByRole("button", { name: "Upvote comment, 5 net votes" })
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "Upvote comment, 5 net votes" })
        .getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(
      await page.getByRole("button", { name: "Edit" }).count(),
      1,
      "Only the member's own comment is editable",
    );
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    await page.getByRole("button", { name: "Post reply" }).first().click();
    await page.getByText("Write something first.").waitFor();
    await page
      .getByLabel("Your reply")
      .first()
      .fill("Three days at room temperature.");
    await page.getByRole("button", { name: "Post reply" }).first().click();
    await page
      .getByLabel("Your reply")
      .first()
      .waitFor({ state: "detached" })
      .catch(() => undefined);
    assert.deepEqual(
      calls.find((c) => c.m === "POST" && c.path === "/api/comments").body,
      {
        content: "Three days at room temperature.",
        postId: id,
        parentCommentId: root,
      },
    );
    // A top-level reply re-reads the member thread so the new comment gets its owner tools at once.
    const reads = () =>
      calls.filter(
        (c) =>
          c.m === "GET" && c.path === `/api/posts/${id}/comments` && c.auth,
      ).length;
    const before = reads();
    await page.getByLabel("Your reply").last().fill("Thanks, that helps.");
    await page.getByRole("button", { name: "Post reply" }).last().click();
    await page.waitForFunction(() => true);
    for (let i = 0; i < 50 && reads() === before; i++)
      await page.waitForTimeout(100);
    assert.ok(
      reads() > before,
      "member thread re-read after a top-level reply",
    );
    await page.getByRole("button", { name: "Edit" }).first().click();
    await page
      .getByLabel("Edit comment")
      .fill("How long should the finish cure?");
    await audit(page);
    await page.getByRole("button", { name: "Save comment" }).click();
    await page.getByLabel("Edit comment").waitFor({ state: "detached" });
    assert.deepEqual(
      calls.find((c) => c.m === "PATCH" && c.path === `/api/comments/${reply}`)
        .body,
      { content: "How long should the finish cure?" },
    );
    await page
      .getByRole("button", { name: "Delete", exact: true })
      .nth(1)
      .click();
    await page.getByRole("button", { name: "Delete comment" }).click();
    await page
      .getByRole("button", { name: "Delete comment" })
      .waitFor({ state: "detached" });
    assert.ok(
      calls.some(
        (c) => c.m === "DELETE" && c.path === `/api/comments/${reply}`,
      ),
    );
    console.log(
      "PASS comment votes, reply to a comment, owner edit and delete; similar posts exclude self",
    );

    // Owner deletes the post (legacy parity) and lands on the feed.
    await page
      .getByRole("button", { name: "Delete", exact: true })
      .first()
      .click();
    await page.getByRole("button", { name: "Keep post" }).waitFor();
    await page.getByRole("button", { name: "Delete permanently" }).click();
    await page.waitForURL(site + "/home");
    assert.ok(
      calls.some((c) => c.m === "DELETE" && c.path === `/api/posts/${id}`),
    );
    await page
      .getByRole("link", { name: "Refinish a pine desk" })
      .first()
      .waitFor();
    await page.getByRole("link", { name: "Omar Nabil" }).waitFor();
    assert.doesNotMatch(await page.content(), /omar@private\.example/);
    // J26: experts are ordered by nonnegative reputation, with the score shown.
    const experts = page.getByRole("region", { name: "Suggested experts" });
    assert.deepEqual(await experts.getByRole("link").allInnerTexts(), [
      "Laila Kamal",
      "Omar Nabil",
    ]);
    await experts.getByText("Carpenter · 3 reputation").waitFor();
    // J26: a failed panel says so and recovers on demand instead of vanishing.
    const top = page.getByRole("region", { name: "Top experts" });
    await top.getByText("This list could not load.").waitFor();
    panels.topStatus = 200;
    await top.getByRole("button", { name: "Try again" }).click();
    await top.getByRole("link", { name: "Hoda Samir" }).waitFor();
    await top.getByText("1,200 reputation").waitFor();
    assert.equal(
      await top.getByRole("button", { name: "Try again" }).count(),
      0,
    );

    // Job votes and similar jobs.
    await page.goto(site + "/job/" + id);
    await page.getByRole("button", { name: "Downvote job" }).click();
    await page
      .getByRole("button", { name: "Upvote job, -1 net votes" })
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "Downvote job" })
        .getAttribute("aria-pressed"),
      "true",
    );
    const similar = page.getByRole("region", { name: "Similar jobs" });
    await similar.getByRole("link", { name: "Refinish a pine desk" }).waitFor();
    // Author, area, budget, relevance and date context survive (legacy SimilarJobs).
    assert.match(
      await similar.locator("small").first().innerText(),
      // One budget display on every surface (#413 L8).
      /^by Nour Hassan · Zamalek · \$120\.00 · 75% match · 2d ago/,
    );
    // An empty list is stated, not hidden.
    await page.goto(site + "/jobs");
    await page
      .getByRole("region", { name: "Suggested questions" })
      .getByText("No suggested questions yet.")
      .waitFor();
    console.log(
      "PASS owner post delete, job votes, similar/suggested jobs and experts with context; empty and failed panels retry",
    );
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
}
