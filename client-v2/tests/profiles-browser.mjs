// W5 profiles and search (C13–C17) with synthetic Firebase and API responses.
import assert from "node:assert/strict";
import { audit } from "./a11y.mjs";

export const expert = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
const me = "8f5a6c1e-1b2c-4d3e-8f90-123456789abd";
export const expertProfile = {
  id: expert,
  userId: "hidden-identity",
  firstName: "Dina",
  lastName: "Fathy",
  email: "dina@private.example",
  phoneNumber: "+201000000000",
  jobTitle: "Interior architect",
  bio: "I plan home libraries and commission oak furniture for compact apartments.",
  skills: ["Oak", "Interiors"],
  postCount: 12,
  commentCount: 46,
  postsUpvotes: 200,
  commentsUpvotes: 82,
  postsDownvotes: 1,
  commentsDownvotes: 2,
  rating: 4.8,
  ratingCount: 9,
  reputation: 120,
};

// Server-side documents served by the architecture mock API.
export const profileDocs = {
  [expert]: expertProfile,
  [me]: { ...expertProfile, id: me, firstName: "Amr", lastName: "Salem" },
};

export async function profilesFlow(browser, site, origin, postId) {
  const calls = [];
  const mine = {
    ...expertProfile,
    id: me,
    firstName: "Amr",
    lastName: "Salem",
    email: "amr@example.invalid",
    phoneNumber: "",
    username: "amr",
    jobTitle: "Furniture maker",
    isOnboarded: true,
    isBanned: false,
  };
  const post = (n) => ({
    id: postId.slice(0, -2) + String(n).padStart(2, "0"),
    title: `Oak question ${n}`,
    content: "How do I keep oak shelves from sagging?",
    author: { id: expert, firstName: "Dina", lastName: "Fathy" },
    createdAt: new Date().toISOString(),
    upvotes: n,
    downvotes: 0,
    comments: 0,
  });
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const account = {
    localId: "w5-user",
    email: "amr@example.invalid",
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
      calls.push({
        m: req.method(),
        path: url.pathname,
        search: url.search,
        auth,
        body,
      });
      const page = Number(url.searchParams.get("page") ?? 1);
      if (url.pathname === `/api/profiles/${expert}/posts/paged`)
        return reply({
          data: page === 1 ? [1, 2].map(post) : [post(3)],
          pagination: { currentPage: page, pageSize: 10, totalItems: 12 },
        });
      if (url.pathname === `/api/profiles/${expert}/comments/paged`)
        return reply({
          data: [
            {
              id: postId,
              content: "Hide a steel bar along the back.",
              postId,
              postTitle: "Oak shelves",
              createdAt: new Date().toISOString(),
            },
          ],
          pagination: { currentPage: 1, pageSize: 10, totalItems: 1 },
        });
      if (url.pathname === "/api/search/posts") return reply([post(7)]);
      if (url.pathname === "/api/search/users")
        return reply([{ ...expertProfile, rank: 1 }]);
      if (url.pathname === "/api/search/jobs") return reply([]);
      if (auth !== "Bearer synthetic-local-session") return reply({}, 401);
      if (url.pathname === "/api/profiles" && req.method() === "GET")
        return reply(mine);
      if (url.pathname === "/api/profiles" && req.method() === "PUT") {
        Object.assign(mine, body);
        return reply(mine);
      }
      if (url.pathname === "/api/profiles/is-username-available/taken")
        return reply(false);
      if (url.pathname.startsWith("/api/profiles/is-username-available/"))
        return reply(true);
      if (url.pathname === "/api/jobs/offers" && req.method() === "POST")
        return reply(
          {
            id: postId,
            ...body,
            isAccepted: false,
            isDeclined: false,
            author: mine,
            worker: expertProfile,
          },
          201,
        );
      return reply({}, 404);
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));

    // C14 guest: server-rendered public fields only, paged history, query tabs.
    const res = await page.goto(site + "/profile/" + expert);
    const html = await res.text();
    assert.doesNotMatch(
      html,
      /private\.example|\+201000000000|hidden-identity/,
    );
    await page.getByRole("heading", { level: 1, name: "Dina Fathy" }).waitFor();
    await page.getByRole("link", { name: "Oak question 2" }).waitFor();
    assert.equal(calls.find((c) => c.path.endsWith("/posts/paged")).auth, null);
    await page.getByRole("button", { name: "Show more" }).click();
    await page.getByRole("link", { name: "Oak question 3" }).waitFor();
    assert.match(
      calls.filter((c) => c.path.endsWith("/posts/paged")).pop().search,
      /page=2/,
    );
    await page.getByRole("link", { name: "Answers" }).click();
    await page.waitForURL(site + `/profile/${expert}?tab=answers`);
    await page.getByText("Hide a steel bar along the back.").waitFor();
    await page.reload();
    await page.getByText("Hide a steel bar along the back.").waitFor();
    assert.equal(
      await page.getByRole("link", { name: "Hire me" }).getAttribute("href"),
      `/login?returnTo=%2Fprofile%2F${expert}`,
    );
    await audit(page);
    console.log(
      "PASS C14 guest-safe profile, no private fields, paged history and tabs across reload",
    );

    // C13 protected; C14 offer as a member; own C14 redirects to C13.
    await page.goto(site + "/profile");
    await page.waitForURL(site + "/login?returnTo=%2Fprofile");
    await page.getByLabel("Email address").fill(account.email);
    await page.getByLabel("Password").fill("local-only");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(site + "/profile");
    await page.getByRole("heading", { level: 1, name: "Amr Salem" }).waitFor();
    await page.getByRole("button", { name: "Edit profile" }).click();
    await page.getByLabel("Phone number").fill("123");
    await page.getByLabel("Username").fill("taken");
    await page.getByRole("button", { name: "Save profile" }).click();
    await page
      .getByText("Enter 10–18 digits, optionally starting with +.")
      .waitFor();
    await page.getByLabel("Phone number").fill("+201000000001");
    await page.getByRole("button", { name: "Save profile" }).click();
    await page.getByText("That username is taken.").waitFor();
    await page.getByLabel("Username").fill("amr.salem");
    await page
      .getByRole("textbox", { name: "Skills" })
      .fill("Oak, Walnut, Oak");
    await audit(page);
    await page.getByRole("button", { name: "Save profile" }).click();
    await page.getByText("Profile saved.").waitFor();
    const put = calls.find((c) => c.m === "PUT" && c.path === "/api/profiles");
    assert.deepEqual(put.body, {
      firstName: "Amr",
      lastName: "Salem",
      username: "amr.salem",
      jobTitle: "Furniture maker",
      phoneNumber: "+201000000001",
      bio: expertProfile.bio,
      skills: ["Oak", "Walnut"],
    });
    await page.goto(site + "/profile/" + me).catch(() => undefined);
    await page.waitForURL(site + "/profile");
    await page.goto(site + "/profile/" + expert);
    await page.getByRole("button", { name: "Hire me" }).click();
    await page.getByRole("button", { name: "Send offer" }).click();
    await page.getByText("Check the highlighted fields.").waitFor();
    // J9: CreateJobOfferRequest limits (500/1000/450), not the posting limits.
    assert.equal(
      await page.getByLabel("Offer title").getAttribute("maxlength"),
      "500",
    );
    assert.equal(
      await page.getByLabel("Describe the work").getAttribute("maxlength"),
      "1000",
    );
    assert.equal(
      await page.getByLabel("Location").getAttribute("maxlength"),
      "450",
    );
    await page.getByLabel("Offer title").fill("Plan a home library");
    await page
      .getByLabel("Describe the work")
      .fill("Design oak shelving for a small study.");
    await page.getByLabel("Location").fill("Maadi, Cairo");
    // J5: the same strict parser as bids; nothing is sent for an ambiguous amount.
    await page.getByLabel("Budget (USD)").fill("12,50");
    await page.getByRole("button", { name: "Send offer", exact: true }).click();
    await page.getByText("Use a dot for cents, like 12.50.").waitFor();
    assert.ok(!calls.some((c) => c.path === "/api/jobs/offers"));
    await page.getByLabel("Budget (USD)").fill("1,200");
    await page.getByText("Offer: $1,200.00").waitFor();
    await page
      .getByRole("button", { name: "Send offer for $1,200.00" })
      .click();
    await page.getByText("Offer sent.").waitFor();
    assert.deepEqual(calls.find((c) => c.path === "/api/jobs/offers").body, {
      title: "Plan a home library",
      description: "Design oak shelving for a small study.",
      area: "Maadi, Cairo",
      budget: 1200,
      workerId: expert,
    });
    console.log(
      "PASS C13 edit with validation and username check; C14 own redirect and member offer",
    );

    // C15–C17: query-only state, Unicode, tab carry-over, job filters and reset.
    await page.goto(
      site + "/search/p?query=" + encodeURIComponent("خشب & oak"),
    );
    await page.getByText("1 result for “خشب & oak”").waitFor();
    assert.equal(
      new URL(
        "http://x" +
          calls.filter((c) => c.path === "/api/search/posts").pop().path +
          calls.filter((c) => c.path === "/api/search/posts").pop().search,
      ).searchParams.get("query"),
      "خشب & oak",
    );
    await page.getByRole("link", { name: "People" }).click();
    await page.waitForURL(
      site + "/search/u?query=" + encodeURIComponent("خشب & oak"),
    );
    await page
      .getByRole("link", { name: "View profile: Dina Fathy" })
      .waitFor();
    assert.doesNotMatch(
      await page.content(),
      /private\.example|\+201000000000/,
    );
    await audit(page);
    await page.goto(site + "/search/jobs?query=oak");
    await page.getByLabel("Area").fill("Maadi");
    await page.getByLabel("Min. $").fill("100");
    await page.getByLabel("Remote only").check();
    await page.getByRole("button", { name: "Apply filters" }).click();
    await page.waitForURL(
      site + "/search/jobs?query=oak&area=Maadi&minBudget=100&isRemote=true",
    );
    await page.reload();
    await page.getByText("0 results for “oak”").waitFor();
    assert.equal(
      calls.filter((c) => c.path === "/api/search/jobs").pop().search,
      "?query=oak&limit=20&isRemote=true&area=Maadi&minBudget=100",
    );
    await page.getByRole("button", { name: "Clear filters" }).click();
    await page.waitForURL(site + "/search/jobs?query=oak");
    await page.goto(site + "/search/u");
    await page.getByText("Type a word or phrase to search.").waitFor();
    await audit(page);
    console.log(
      "PASS C15–C17 Unicode query, tab carry-over, filters across reload, reset and empty state",
    );
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
}
