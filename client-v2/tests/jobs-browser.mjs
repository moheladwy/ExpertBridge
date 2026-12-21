// W4 jobs, applications, offers and projects (C07–C12, C19–C21) with synthetic Firebase and API.
import assert from "node:assert/strict";
import { audit } from "./a11y.mjs";

const hirer = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
const worker = "8f5a6c1e-1b2c-4d3e-8f90-123456789abd";
const content =
  "Two oak units, each ninety centimetres wide, with materials, finishing and installation included.";

export async function jobsFlow(browser, site, origin, jobId) {
  const second = jobId.slice(0, -1) + "9";
  const appId = jobId.slice(0, -1) + "8";
  const offerIds = [jobId.slice(0, -1) + "7", jobId.slice(0, -1) + "6"];
  const projectId = jobId.slice(0, -1) + "5";
  const chatId = "1c16c943-c82b-4651-9e00-865ab46cc4dd";
  const state = {
    profile: worker,
    applied: false,
    hired: false,
    deleted: false,
    projectStatus: "Accepted",
    offers: { [offerIds[0]]: "pending", [offerIds[1]]: "pending" },
  };
  const posting = (id, extra = {}) => ({
    id,
    title: id === jobId ? "Build oak bookshelves" : "Restore a dining table",
    content,
    author: {
      id: hirer,
      userId: "hidden-identity",
      firstName: "Nour",
      lastName: "Hassan",
    },
    createdAt: new Date(Date.now() - 3600_000).toISOString(),
    budget: id === jobId ? 850 : 320,
    area: id === jobId ? "Maadi, Cairo" : "Zamalek, Cairo",
    isAppliedFor: id === jobId && state.applied && state.profile === worker,
    upvotes: 0,
    downvotes: 0,
    comments: 0,
    ...extra,
  });
  const people = {
    author: { id: hirer, firstName: "Nour", lastName: "Hassan" },
    worker: { id: worker, firstName: "Amr", lastName: "Salem" },
  };
  const offer = (id, i) => ({
    id,
    title: ["Fit a sliding door", "Paint a hallway"][i],
    description: content,
    budget: 460,
    area: "Dokki, Giza",
    isAccepted: state.offers[id] === "accepted",
    isDeclined: state.offers[id] === "declined",
    createdAt: new Date().toISOString(),
    ...people,
  });
  const project = () => ({
    id: projectId,
    chatId,
    title: "Build oak bookshelves",
    description: content,
    status: state.projectStatus,
    area: "Maadi, Cairo",
    actualCost: 850,
    authorId: hirer,
    workerId: worker,
    ...people,
  });
  const calls = [];
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const account = () => ({
    localId: "w4-" + state.profile.slice(-1),
    email: "w4@example.invalid",
    emailVerified: true,
    lastLoginAt: String(Date.now()),
    createdAt: "1797800000000",
  });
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
            ...account(),
            idToken: "synthetic-local-session",
            refreshToken: "local-placeholder",
            expiresIn: "3600",
          });
        if (op === "lookup") return reply({ users: [account()] });
      }
      if (url.origin !== origin) return route.abort();
      const auth = req.headers().authorization ?? null;
      const body = req.postDataJSON?.() ?? null;
      const m = req.method();
      // Discovery panels (W6) are optional side reads; this flow asserts the job calls only.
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
      calls.push({ m, path: url.pathname, auth, body });
      if (url.pathname === "/api/jobpostings/feed")
        return reply(
          body.page === 1
            ? {
                jobPostings: state.deleted ? [] : [posting(jobId)],
                pageInfo: {
                  hasNextPage: true,
                  endCursor: 1,
                  nextIdCursor: jobId,
                },
              }
            : {
                jobPostings: [posting(second), posting(jobId)],
                pageInfo: { hasNextPage: false },
              },
        );
      if (auth !== "Bearer synthetic-local-session") return reply({}, 401);
      if (url.pathname === "/api/profiles")
        return reply({
          id: state.profile,
          email: "w4@example.invalid",
          isOnboarded: true,
          isBanned: false,
        });
      if (url.pathname === "/api/jobpostings/" + jobId) {
        if (state.deleted) return reply({}, 404);
        if (m === "PATCH") return reply(posting(jobId, body));
        if (m === "DELETE") {
          state.deleted = true;
          return reply({}, 204);
        }
        return reply(posting(jobId));
      }
      if (url.pathname === `/api/jobpostings/${jobId}/apply` && m === "POST") {
        state.applied = true;
        return reply({}, 201);
      }
      if (url.pathname === `/api/jobpostings/${jobId}/applications`)
        return state.profile !== hirer
          ? reply({}, 403)
          : reply(
              state.applied
                ? [
                    {
                      id: appId,
                      jobPostingId: jobId,
                      applicantId: worker,
                      coverLetter: "I can start Monday.",
                      offeredCost: 800,
                      status: state.hired ? "Hired" : "Pending",
                      appliedAt: new Date().toISOString(),
                      jobId: state.hired ? projectId : null,
                      applicant: {
                        id: worker,
                        userId: "u",
                        firstName: "Amr",
                        lastName: "Salem",
                        jobTitle: "Furniture maker",
                        reputation: 5,
                        jobsDone: 3,
                      },
                    },
                  ]
                : [],
            );
      if (
        url.pathname === `/api/jobs/applications/${appId}/accept` &&
        m === "PATCH"
      ) {
        state.hired = true;
        return reply(project());
      }
      if (url.pathname === "/api/jobs/offers/received")
        return reply(offerIds.slice(0, 1).map((id) => offer(id, 0)));
      if (url.pathname === "/api/jobs/offers")
        return reply(
          state.offers[offerIds[1]] === "withdrawn"
            ? []
            : [offer(offerIds[1], 1)],
        );
      if (
        url.pathname === `/api/jobs/offers/${offerIds[0]}/status` &&
        m === "PATCH"
      ) {
        state.offers[offerIds[0]] = body.status;
        return reply(offer(offerIds[0], 0));
      }
      if (
        url.pathname === `/api/jobs/offers/${offerIds[1]}` &&
        m === "DELETE"
      ) {
        state.offers[offerIds[1]] = "withdrawn";
        return reply({}, 204);
      }
      if (url.pathname === "/api/jobs")
        return reply([
          project(),
          {
            ...project(),
            id: second,
            status: "Completed",
            title: "Old table repair",
          },
        ]);
      if (url.pathname === "/api/jobs/" + projectId) return reply(project());
      if (url.pathname === `/api/jobs/${projectId}/status` && m === "PATCH") {
        state.projectStatus = body.status;
        return reply(project());
      }
      if (url.pathname === "/api/messages") return reply([]);
      if (url.pathname === "/api/messagingHub/negotiate") return reply({}, 503);
      return reply({}, 404);
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    async function signIn(profile, returnTo) {
      state.profile = profile;
      await page.goto(site + "/login?returnTo=" + encodeURIComponent(returnTo));
      await page.getByLabel("Email address").fill("w4@example.invalid");
      await page.getByLabel("Password").fill("local-only");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL(site + returnTo);
    }
    async function signOut() {
      await page.goto(site + "/AboutUs");
      await page.getByRole("button", { name: "Sign out" }).first().click();
      await page.getByRole("link", { name: "Sign in" }).first().waitFor();
    }

    // C07 guest feed and C08 feed entry with /job canonical.
    await page.goto(site + "/jobs");
    await page
      .getByRole("link", { name: "Build oak bookshelves", exact: true })
      .waitFor();
    assert.equal(calls[0].auth, null);
    await page.getByRole("button", { name: "Show more jobs" }).click();
    await page.getByText("You’ve seen every open job.").waitFor();
    assert.equal(await page.locator("article h2").count(), 2);
    await page.getByRole("button", { name: "Highest budget" }).click();
    assert.equal(
      (await page.locator("article h2").allInnerTexts())[0],
      "Build oak bookshelves",
    );
    await audit(page);
    await page
      .getByRole("link", { name: "Build oak bookshelves", exact: true })
      .click();
    await page.waitForURL(site + "/jobs/" + jobId);
    await page
      .getByRole("heading", { level: 1, name: "Build oak bookshelves" })
      .waitFor();
    assert.equal(
      await page.locator("link[rel=canonical]").getAttribute("href"),
      "https://staging.example.invalid/job/" + jobId,
    );
    assert.equal(
      await page
        .getByRole("link", { name: "Sign in to apply" })
        .getAttribute("href"),
      "/login?returnTo=%2Fjobs%2F" + jobId,
    );
    await audit(page);
    console.log(
      "PASS C07 guest feed, paging and sorting; C08 feed entry, canonical and guest apply link",
    );

    // C09 worker applies; application state is only known in the browser.
    await signIn(worker, "/job/" + jobId);
    await page.getByRole("button", { name: "Apply for this job" }).click();
    await page.getByRole("button", { name: "Send application" }).click();
    await page.getByText("Enter your price from $0 to $1,000,000.").waitFor();
    await page.getByLabel("Your price (USD)").fill("800");
    await page
      .getByLabel("Message to the hirer (optional)")
      .fill("I can start Monday.");
    await page.getByRole("button", { name: "Send application" }).click();
    await page.getByText("You applied for this job.").waitFor();
    assert.deepEqual(calls.find((c) => c.path.endsWith("/apply")).body, {
      jobPostingId: jobId,
      offeredCost: 800,
      coverLetter: "I can start Monday.",
    });
    await page.goto(site + `/job/${jobId}/applications`);
    await page
      .getByText(
        "Only the person who posted this job can review its applicants.",
      )
      .first()
      .waitFor();
    assert.ok(
      !calls.some((c) => c.path.endsWith("/applications")),
      "Non-owners never request applicants",
    );
    console.log(
      "PASS C09 worker apply with validation; C10 refuses non-owner without fetching applicants",
    );

    // C19 received offer accept, sent tab via query, reload keeps tab, withdraw.
    await page.goto(site + "/offers");
    await page.getByRole("button", { name: "Accept offer" }).click();
    await page
      .getByText("Offer accepted. Your project is in My jobs.")
      .waitFor();
    assert.deepEqual(
      calls.find(
        (c) => c.path.endsWith("/status") && c.path.includes("/offers/"),
      ).body,
      { status: "accepted" },
    );
    await page.getByRole("link", { name: "Open my jobs" }).first().waitFor();
    await page.getByRole("link", { name: "Sent" }).click();
    await page.waitForURL(site + "/offers?tab=sent");
    await page.reload();
    await page.getByRole("heading", { name: "Paint a hallway" }).waitFor();
    await audit(page);
    await page.getByRole("button", { name: "Withdraw offer" }).click();
    await page.getByText("You haven’t sent any offers.").waitFor();
    console.log(
      "PASS C19 accept received offer, query tabs across reload and withdraw sent offer",
    );

    // C20 lists and C21 worker lifecycle step.
    await page.goto(site + "/my-jobs");
    await page
      .getByRole("heading", { name: "Build oak bookshelves" })
      .waitFor();
    await page.getByRole("link", { name: "Completed" }).click();
    await page.getByRole("heading", { name: "Old table repair" }).waitFor();
    await page.getByRole("link", { name: "Active" }).click();
    await audit(page);
    await page.getByRole("link", { name: "Open project" }).click();
    await page.waitForURL(site + "/my-jobs/" + projectId);
    await page.getByRole("button", { name: "Start job" }).click();
    await page.getByRole("button", { name: "Submit for approval" }).click();
    await page
      .getByText("Waiting for the hirer to approve the completed work.")
      .waitFor();
    assert.equal(state.projectStatus, "PendingClientApproval");
    console.log("PASS C20 active/completed and C21 worker start and submit");

    // Hirer: approve on C21, review applicants on C10, edit and delete on C12.
    await signOut();
    await signIn(hirer, "/my-jobs/" + projectId);
    await page.getByRole("button", { name: "Approve completed work" }).click();
    await page.getByText("Completed").first().waitFor();
    assert.equal(state.projectStatus, "Completed");
    await page.goto(site + "/job/" + jobId);
    await page.getByRole("link", { name: "View applicants" }).click();
    await page.waitForURL(site + `/job/${jobId}/applications`);
    await page.getByText("I can start Monday.").waitFor();
    await audit(page);
    await page.getByRole("button", { name: "Hire Amr" }).click();
    await page.getByText("You hired Amr Salem.").waitFor();
    await page.getByRole("link", { name: "Open project" }).waitFor();
    console.log("PASS C21 hirer approval; C10 owner review and hire");
    await page.goto(site + "/jobs");
    await page
      .getByRole("link", { name: "Build oak bookshelves", exact: true })
      .waitFor();
    await page.goto(site + `/job-postings/${jobId}/edit`);
    await page.getByLabel("Budget (USD)").fill("0");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByText("Enter a budget from $1 to $1,000,000.").waitFor();
    await page.getByLabel("Budget (USD)").fill("900");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL(site + "/job/" + jobId);
    assert.deepEqual(
      calls
        .filter(
          (c) => c.m === "PATCH" && c.path === "/api/jobpostings/" + jobId,
        )
        .pop().body,
      {
        title: "Build oak bookshelves",
        content,
        budget: 900,
        area: "Maadi, Cairo",
      },
    );
    await page.goto(site + `/job-postings/${jobId}/edit`);
    await page.getByRole("button", { name: "Delete job" }).click();
    await audit(page);
    await page.getByRole("button", { name: "Delete permanently" }).click();
    await page.waitForURL(site + "/jobs");
    await page
      .getByText(/No open jobs yet|You’ve seen every open job|Show more jobs/)
      .first()
      .waitFor();
    assert.equal(
      await page
        .getByRole("link", { name: "Build oak bookshelves", exact: true })
        .count(),
      0,
      "Deleted job never returns from retained pages (#461)",
    );
    await page.goto(site + "/job-postings/create");
    await page.getByLabel("Job title").fill("Sliding door");
    await page.getByRole("button", { name: "Publish job" }).click();
    await page.getByText("Use at least 3 words.").waitFor();
    await audit(page);
    console.log(
      "PASS C12 owner validation, edit and delete without retained page (#461); C11 validation",
    );
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
}
