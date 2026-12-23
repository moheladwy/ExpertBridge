// W5 profiles and search (C13–C17) with synthetic Firebase and API responses.
// #413 regressions: J1 phone privacy, J14 round trips, J17 identity, J25 support, J28 search
// reach and J32 unsaved clears. The header flow (J6, J20, J21) runs at the end.
import assert from "node:assert/strict";
import { audit } from "./a11y.mjs";
import { headerFlow } from "./header-browser.mjs";

export const expert = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
const me = "8f5a6c1e-1b2c-4d3e-8f90-123456789abd";
// Seeded contact data that must never reach a page, a Flight payload or metadata.
const expertPhone = "+201555000111";
const myPhone = "+201555000222";
const photo = "https://lh3.googleusercontent.com/a/dina-photo";
const brokenPhoto = "https://lh3.googleusercontent.com/a/broken";
export const expertProfile = {
  id: expert,
  userId: "hidden-identity",
  firstName: "Dina",
  lastName: "Fathy",
  username: "dina.f",
  email: "dina@private.example",
  phoneNumber: expertPhone,
  profilePictureUrl: photo,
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
const privateData =
  /private\.example|201555000|hidden-identity|amr@example\.invalid/;

// Server-side documents served by the architecture mock API.
export const profileDocs = {
  [expert]: expertProfile,
  [me]: {
    ...expertProfile,
    id: me,
    firstName: "Amr",
    lastName: "Salem",
    email: "amr@example.invalid",
    phoneNumber: myPhone,
    profilePictureUrl: brokenPhoto,
  },
};
const long64 =
  "Structural timber framing and load-bearing joinery assessment AB";
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
function deferred() {
  let release;
  const promise = new Promise((r) => (release = r));
  return { promise, release };
}
const searchParam = (call, name) => new URLSearchParams(call.search).get(name);

export async function profilesFlow(browser, site, origin, postId) {
  const calls = [];
  const mine = {
    ...expertProfile,
    id: me,
    firstName: "Amr",
    lastName: "Salem",
    email: "amr@example.invalid",
    phoneNumber: myPhone,
    profilePictureUrl: brokenPhoto,
    username: "amr",
    jobTitle: "Furniture maker",
    skills: ["Marketing, Sales", long64],
    isOnboarded: true,
    isBanned: false,
  };
  const control = {
    holdQuestions: null,
    holdLookup: null,
    holdOnce: null,
    failPage2: false,
    failSearch: 0,
    // Fields the fake API ignores on PUT, as ProfileService ignores blank values.
    ignore: [],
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
  const person = (n) => ({
    id: "8f5a6c1e-1b2c-4d3e-8f90-" + String(n).padStart(12, "0"),
    firstName: "Person",
    lastName: String(n),
    username: "person" + n,
    email: `person${n}@private.example`,
    phoneNumber: expertPhone,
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
      if (url.hostname === "lh3.googleusercontent.com")
        return url.pathname === "/a/dina-photo"
          ? route.fulfill({
              status: 200,
              body: pixel,
              contentType: "image/png",
            })
          : route.abort();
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
      const query = url.searchParams.get("query");
      if (url.pathname === `/api/profiles/${expert}/posts/paged`) {
        if (page === 1 && control.holdQuestions)
          await control.holdQuestions.promise;
        if (page === 1 && control.holdOnce) {
          // K6: this (first) reply is released only after a newer one for the same tab.
          const held = control.holdOnce;
          control.holdOnce = null;
          await held.promise;
          return reply({
            data: [{ ...post(9), title: "Stale question" }],
            pagination: { currentPage: 1, pageSize: 10, totalItems: 1 },
          });
        }
        if (page === 2 && control.failPage2) {
          control.failPage2 = false;
          return reply({}, 503);
        }
        return reply({
          // Page 2 repeats a row from page 1; it must not be shown twice.
          data: page === 1 ? [1, 2].map(post) : [post(2), post(3)],
          pagination: { currentPage: page, pageSize: 10, totalItems: 12 },
        });
      }
      if (url.pathname === `/api/profiles/${expert}/comments/paged`)
        return reply({
          data: [
            {
              id: postId,
              content: "Hide a steel bar along the back.",
              postId,
              postTitle: "Oak shelves",
              createdAt: new Date().toISOString(),
              upvotes: 9,
              downvotes: 2,
            },
          ],
          pagination: { currentPage: 1, pageSize: 10, totalItems: 1 },
        });
      if (url.pathname.startsWith("/api/search/") && control.failSearch > 0) {
        control.failSearch--;
        return reply({}, 503);
      }
      if (url.pathname === "/api/search/posts") return reply([post(7)]);
      if (url.pathname === "/api/search/users")
        return reply(
          query === "many"
            ? Array.from({ length: 100 }, (_, i) => person(i + 1))
            : [{ ...expertProfile, rank: 1 }],
        );
      if (url.pathname === "/api/search/jobs") return reply([]);
      if (auth !== "Bearer synthetic-local-session") return reply({}, 401);
      if (url.pathname === "/api/profiles" && req.method() === "GET")
        return reply(mine);
      if (url.pathname === "/api/profiles" && req.method() === "PUT") {
        // Like ProfileService (#472): omitted fields keep their values, "" clears job title and bio.
        for (const [k, v] of Object.entries(body)) {
          if (control.ignore.includes(k)) continue;
          if (v === "" && (k === "jobTitle" || k === "bio")) mine[k] = null;
          else if (v) mine[k] = v;
        }
        return reply(mine);
      }
      if (url.pathname === "/api/profiles/is-username-available/taken")
        return reply(false);
      if (url.pathname === "/api/profiles/is-username-available/broken")
        return reply({}, 503);
      if (
        url.pathname === "/api/profiles/is-username-available/amr.salem" &&
        control.holdLookup
      )
        await control.holdLookup.promise;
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
    assert.doesNotMatch(await res.text(), privateData);
    // J1: neither the Flight (RSC) payload nor metadata carry contact fields, for anyone.
    for (const id of [expert, me]) {
      const flight = await fetch(site + "/profile/" + id, {
        headers: { RSC: "1" },
      });
      assert.equal(flight.status, 200);
      assert.doesNotMatch(await flight.text(), privateData, id);
    }
    assert.doesNotMatch(
      (await page.locator("head").innerHTML()) + (await page.title()),
      privateData,
    );
    await page.getByRole("heading", { level: 1, name: "Dina Fathy" }).waitFor();
    await page.getByRole("link", { name: "Oak question 2" }).waitFor();
    assert.equal(calls.find((c) => c.path.endsWith("/posts/paged")).auth, null);
    // J17: approved provider photo, post-only question totals and a separate answer score.
    const avatar = page.locator(".eb-avatar-lg img");
    assert.equal(await avatar.getAttribute("src"), photo);
    await page.waitForFunction(
      () => document.querySelector(".eb-avatar-lg img")?.naturalWidth === 1,
    );
    const stat = (label) =>
      page
        .locator(".eb-stats > div")
        .filter({ has: page.getByText(label, { exact: true }) })
        .locator("dd")
        .innerText();
    assert.equal(await stat("Question upvotes"), "200");
    assert.equal(await stat("Answer score"), "80");
    // J14: page 2 fails once; shown rows stay and the retry appends only unseen rows.
    control.failPage2 = true;
    await page.getByRole("button", { name: "Show more" }).click();
    await page.getByText("More history could not load.").waitFor();
    assert.equal(
      await page.getByRole("link", { name: "Oak question 1" }).count(),
      1,
    );
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByRole("link", { name: "Oak question 3" }).waitFor();
    assert.equal(
      await page.getByRole("link", { name: "Oak question 2" }).count(),
      1,
    );
    assert.match(
      calls.filter((c) => c.path.endsWith("/posts/paged")).pop().search,
      /page=2/,
    );
    await page.getByRole("link", { name: "Answers" }).click();
    await page.waitForURL(site + `/profile/${expert}?tab=answers`);
    await page.getByText("Hide a steel bar along the back.").waitFor();
    await page.getByText("7 votes on this answer").waitFor();
    await page.reload();
    await page.getByText("Hide a steel bar along the back.").waitFor();
    assert.equal(
      await page.getByRole("link", { name: "Hire me" }).getAttribute("href"),
      `/login?returnTo=%2Fprofile%2F${expert}`,
    );
    await audit(page);
    // J14: a late questions reply (reverse completion) never replaces the tab now shown.
    control.holdQuestions = deferred();
    await page.goto(site + "/profile/" + expert);
    await page.getByRole("link", { name: "Answers" }).click();
    await page.getByText("Hide a steel bar along the back.").waitFor();
    control.holdQuestions.release();
    control.holdQuestions = null;
    await page.waitForTimeout(400);
    assert.equal(
      await page.getByRole("link", { name: "Oak question 1" }).count(),
      0,
    );
    await page.getByText("Hide a steel bar along the back.").waitFor();
    // K6 (judge race.log:6-8): Questions → Answers → Questions, the first Questions reply
    // released last. The newer rows, cursor and loading state survive it.
    const stale = deferred();
    control.holdOnce = stale;
    await page.goto(site + "/profile/" + expert);
    for (let i = 0; control.holdOnce && i < 50; i++)
      await page.waitForTimeout(50);
    assert.equal(control.holdOnce, null, "the first Questions read was held");
    await page.getByRole("link", { name: "Answers" }).click();
    await page.getByText("Hide a steel bar along the back.").waitFor();
    await page.getByRole("link", { name: "Questions" }).click();
    await page.waitForURL(site + "/profile/" + expert);
    await page.getByRole("link", { name: "Oak question 2" }).waitFor();
    stale.release();
    await page.waitForTimeout(500);
    assert.equal(
      await page.getByRole("link", { name: "Stale question" }).count(),
      0,
      "an older reply replaced the newer rows",
    );
    assert.deepEqual(
      await page.locator("section[aria-label=Activity] h3").allTextContents(),
      ["Oak question 1", "Oak question 2"],
    );
    const more = page.getByRole("button", { name: "Show more" });
    assert.equal(await more.isEnabled(), true, "cursor or loading state lost");
    await more.click();
    await page.getByRole("link", { name: "Oak question 3" }).waitFor();
    assert.match(
      calls.filter((c) => c.path.endsWith("/posts/paged")).pop().search,
      /page=2/,
    );
    console.log(
      "PASS C14 guest-safe profile (HTML, Flight, metadata), photo, totals, history retry and late replies (K6 reverse completion on a revisited tab)",
    );

    // C13 protected; C14 offer as a member; own C14 redirects to C13.
    await page.goto(site + "/profile");
    await page.waitForURL(site + "/login?returnTo=%2Fprofile");
    await page.getByLabel("Email address").fill(account.email);
    await page.getByLabel("Password").fill("local-only");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(site + "/profile");
    await page.getByRole("heading", { level: 1, name: "Amr Salem" }).waitFor();
    // J17: a photo that fails to load falls back to initials.
    await page.locator(".eb-avatar-lg", { hasText: "AS" }).waitFor();
    assert.doesNotMatch(await page.content(), /201555000/);
    await page.getByRole("button", { name: "Edit profile" }).click();
    // J1: no phone field and no privacy promise.
    assert.equal(await page.getByLabel("Phone number").count(), 0);
    assert.equal(await page.getByText(/Only you can see/).count(), 0);
    // J14: stored skills are whole items, commas and long names included.
    const skills = page.getByRole("list", { name: "Your skills" });
    assert.deepEqual(await skills.locator("li bdi").allInnerTexts(), [
      "Marketing, Sales",
      long64,
    ]);
    // J32: the username is the one field the API can't clear; that is stopped and explained.
    await page.getByLabel("Username").fill("");
    await page.getByRole("button", { name: "Save profile" }).click();
    await page.getByText(/Your username can’t be removed/).waitFor();
    assert.ok(!calls.some((c) => c.m === "PUT" && c.path === "/api/profiles"));
    // J14: a failed username lookup is not availability.
    await page.getByLabel("Username").fill("broken");
    await page.getByRole("button", { name: "Save profile" }).click();
    await page
      .getByText("We couldn’t check whether that username is free. Try again.")
      .waitFor();
    assert.ok(!calls.some((c) => c.m === "PUT" && c.path === "/api/profiles"));
    await page.getByLabel("Username").fill("taken");
    await page.getByRole("button", { name: "Save profile" }).click();
    await page.getByText("That username is taken.").waitFor();
    assert.ok(!calls.some((c) => c.m === "PUT" && c.path === "/api/profiles"));
    await page.getByLabel("Username").fill("amr.salem");
    await page.getByLabel("Add a skill").fill("Walnut, oiled");
    await page.getByRole("button", { name: "Add skill" }).click();
    await page.getByLabel("Add a skill").fill("walnut, OILED");
    await page.getByLabel("Add a skill").press("Enter");
    await page.getByText("That skill is already listed.").waitFor();
    await audit(page);
    // J14: while the username lookup is pending every field and chip is frozen, so no edit
    // can be made that the submission (which already captured its values) would then drop.
    control.holdLookup = deferred();
    await page.getByRole("button", { name: "Save profile" }).click();
    await page.getByRole("button", { name: "Saving…" }).waitFor();
    for (const label of [
      "First name",
      "Last name",
      "Username",
      "Job title",
      "Bio",
      "Add a skill",
    ])
      assert.equal(
        await page.getByLabel(label).isEditable(),
        false,
        `${label} is editable during the lookup`,
      );
    for (const name of [
      "Remove skill: Marketing, Sales",
      "Remove skill: Walnut, oiled",
      "Add skill",
    ])
      assert.equal(
        await page.getByRole("button", { name }).isDisabled(),
        true,
        `${name} is enabled during the lookup`,
      );
    await page
      .getByLabel("Job title")
      .fill("Edited during the lookup", { timeout: 400 })
      .catch(() => undefined);
    assert.equal(
      await page.getByLabel("Job title").inputValue(),
      mine.jobTitle,
    );
    control.holdLookup.release();
    control.holdLookup = null;
    await page.getByText("Profile saved.").waitFor();
    const put = calls.find((c) => c.m === "PUT" && c.path === "/api/profiles");
    assert.deepEqual(put.body, {
      firstName: "Amr",
      lastName: "Salem",
      username: "amr.salem",
      jobTitle: "Furniture maker",
      bio: expertProfile.bio,
      skills: ["Marketing, Sales", long64, "Walnut, oiled"],
    });
    assert.equal(Object.hasOwn(put.body, "phoneNumber"), false);
    // J32: a change the API ignored is reported, never called saved.
    control.ignore = ["jobTitle"];
    await page.getByRole("button", { name: "Edit profile" }).click();
    await page.getByLabel("Job title").fill("Cabinet maker");
    await page.getByRole("button", { name: "Save profile" }).click();
    await page.getByText(/didn’t apply: job title/).waitFor();
    assert.equal(await page.getByText("Profile saved.").count(), 0);
    await page.getByText("Furniture maker").first().waitFor();
    control.ignore = [];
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
      "PASS C13 edit: no phone, whole skills, lookup failure, unsaved clears; C14 own redirect and offer",
    );

    // C15–C17: query-only state, Unicode, tab carry-over, job filters and reset.
    await page.goto(
      site + "/search/p?query=" + encodeURIComponent("خشب & oak"),
    );
    await page.getByText("1 result for “خشب & oak”").waitFor();
    assert.equal(
      searchParam(
        calls.filter((c) => c.path === "/api/search/posts").pop(),
        "query",
      ),
      "خشب & oak",
    );
    await page.getByRole("link", { name: "People" }).click();
    await page.waitForURL(
      site + "/search/u?query=" + encodeURIComponent("خشب & oak"),
    );
    await page
      .getByRole("link", { name: "View profile: Dina Fathy" })
      .waitFor();
    // J17: handles are shown; contact fields never are.
    await page.getByText("@dina.f").waitFor();
    assert.doesNotMatch(await page.content(), /private\.example|201555000/);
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
      "?query=oak&limit=100&isRemote=true&area=Maadi&minBudget=100",
    );
    await page.getByRole("button", { name: "Clear filters" }).click();
    await page.waitForURL(site + "/search/jobs?query=oak");
    await page.goto(site + "/search/u");
    await page.getByText("Type a word or phrase to search.").waitFor();
    await audit(page);
    console.log(
      "PASS C15–C17 Unicode query, tab carry-over, filters across reload, reset and empty state",
    );

    // J28: the first 100 matches are reachable; query data is not a path.
    await page.goto(site + "/search/u?query=many");
    await page.getByText("100 results for “many”").waitFor();
    for (const n of [21, 100])
      await page
        .getByRole("link", { name: `View profile: Person ${n}`, exact: true })
        .waitFor();
    assert.equal(
      searchParam(
        calls.filter((c) => c.path === "/api/search/users").pop(),
        "limit",
      ),
      "100",
    );
    assert.doesNotMatch(await page.content(), /private\.example|201555000/);
    await page.goto(site + "/search/p?query=oak..wood");
    await page.getByText("1 result for “oak..wood”").waitFor();
    assert.equal(
      searchParam(
        calls.filter((c) => c.path === "/api/search/posts").pop(),
        "query",
      ),
      "oak..wood",
    );
    const before = calls.length;
    await page.goto(site + "/search/p?query=x");
    await page.getByText("Type at least 2 characters to search.").waitFor();
    await page.waitForTimeout(300);
    assert.equal(
      calls.slice(before).filter((c) => c.path.startsWith("/api/search/"))
        .length,
      0,
    );
    // An unchanged query can be retried, by the button or by submitting it again.
    control.failSearch = 1;
    await page.goto(site + "/search/p?query=retry+me");
    await page.getByText("Search is unavailable. Try again.").waitFor();
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByText("1 result for “retry me”").waitFor();
    control.failSearch = 1;
    await page.goto(site + "/search/u?query=again");
    await page.getByText("Search is unavailable. Try again.").waitFor();
    await page.locator("main form[role=search] button[type=submit]").click();
    await page.getByText("1 result for “again”").waitFor();
    assert.equal(new URL(page.url()).search, "?query=again");
    console.log(
      "PASS J28 100 matches (items 21 and 100), oak..wood, 2-character minimum, unchanged-query retry",
    );

    // J25: the approved support address is a working, labelled destination.
    await page.goto(site + "/AboutUs");
    const support = page.getByRole("link", {
      name: "Email support at support@expertbridge.com",
    });
    assert.equal(
      await support.getAttribute("href"),
      "mailto:support@expertbridge.com",
    );
    await audit(page);
    console.log("PASS J25 About support contact");
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
  await headerFlow(browser, site, origin);
}
