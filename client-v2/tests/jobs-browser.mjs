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
  const otherApps = [jobId.slice(0, -1) + "4", jobId.slice(0, -1) + "3"];
  // J33: a stored location longer than the old 120-character display cap.
  const longArea = ("Villa 12, Road 9, Maadi, Cairo. " + "x".repeat(450)).slice(
    0,
    450,
  );
  const state = {
    profile: worker,
    applied: false,
    hired: false,
    deleted: false,
    longArea: false,
    omarRejected: false,
    receivedFailures: 1,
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
    area:
      id === jobId
        ? state.longArea
          ? longArea
          : "Maadi, Cairo"
        : "Zamalek, Cairo",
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
  const project = (extra = {}) => ({
    id: projectId,
    chatId,
    title: "Build oak bookshelves",
    description: content,
    status: state.projectStatus,
    area: "Maadi, Cairo",
    actualCost: 850,
    isPaid: false,
    startedAt: "2026-12-01T09:00:00Z",
    endedAt: null,
    authorId: hirer,
    workerId: worker,
    ...people,
    ...extra,
  });
  const application = (id, status, applicant, extra = {}) => ({
    id,
    jobPostingId: jobId,
    applicantId: applicant.id,
    offeredCost: 800,
    status,
    appliedAt: new Date().toISOString(),
    jobId: null,
    jobAvailable: false,
    applicant: { userId: "u", reputation: 5, ...applicant },
    ...extra,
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
                    application(
                      appId,
                      state.hired ? "Hired" : "Pending",
                      {
                        id: worker,
                        firstName: "Amr",
                        lastName: "Salem",
                        jobTitle: "Furniture maker",
                      },
                      {
                        coverLetter: "I can start Monday.",
                        appliedAt: "2026-12-20T10:00:00Z",
                        jobId: state.hired ? projectId : null,
                        jobAvailable: state.hired,
                      },
                    ),
                    // J8: a status this client cannot read offers no decision.
                    application(
                      otherApps[0],
                      "Withdrawn",
                      {
                        id: otherApps[0],
                        firstName: "Laila",
                        lastName: "Adel",
                      },
                      { appliedAt: "2026-12-19T10:00:00Z" },
                    ),
                    application(
                      otherApps[1],
                      state.omarRejected ? "Rejected" : "Pending",
                      {
                        id: otherApps[1],
                        firstName: "Omar",
                        lastName: "Nabil",
                      },
                      { offeredCost: 950, appliedAt: "2026-12-20T09:00:00Z" },
                    ),
                  ]
                : [],
            );
      if (url.pathname.startsWith("/api/jobs/applications/") && m === "PATCH") {
        if (url.pathname !== `/api/jobs/applications/${appId}/accept`)
          return reply({}, 409);
        state.hired = true;
        return reply(project());
      }
      if (url.pathname === "/api/jobs/offers/received") {
        // J9: the received folder fails once while Sent succeeds late.
        if (state.receivedFailures-- > 0) return reply({}, 503);
        return reply(offerIds.slice(0, 1).map((id) => offer(id, 0)));
      }
      if (url.pathname === "/api/jobs/offers") {
        await new Promise((r) => setTimeout(r, 400));
        return reply(
          state.offers[offerIds[1]] === "withdrawn"
            ? []
            : [offer(offerIds[1], 1)],
        );
      }
      if (
        url.pathname === `/api/jobs/offers/${offerIds[0]}/accept` &&
        m === "PATCH"
      ) {
        state.offers[offerIds[0]] = "accepted";
        return reply(project());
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
          project({
            id: second,
            status: "Completed",
            title: "Old table repair",
            isPaid: true,
            endedAt: "2026-12-10T09:00:00Z",
          }),
          project({
            id: offerIds[0],
            status: "Declined",
            title: "Declined fit-out",
          }),
          project({
            id: offerIds[1],
            status: "Cancelled",
            title: "Cancelled paint job",
          }),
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
    // Automatic paging may load page 2 first when the button scrolls into view (J10); either
    // path must end with the merged page-2 result asserted below.
    await page
      .getByRole("button", { name: "Show more jobs" })
      .click({ timeout: 3000 })
      .catch(() => undefined);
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
    await page.getByText("Enter an amount.").waitFor();
    // J5: ambiguous or malformed amounts are refused before transport, never reinterpreted.
    const price = page.getByLabel("Your price (USD)");
    for (const [typed, why] of [
      ["12,50", "Use a dot for cents, like 12.50."],
      ["10 20", "Remove the spaces inside the amount."],
      ["$12.5x", "Enter digits only, like 1250 or 1,250.50."],
      ["1000000.01", "Enter an amount from $0.00 to $1,000,000.00."],
    ]) {
      await price.fill(typed);
      await page
        .getByRole("button", { name: "Send application", exact: true })
        .click();
      await page.getByText(why).waitFor();
    }
    assert.ok(!calls.some((c) => c.path.endsWith("/apply")));
    await price.fill("1,250.5");
    await page.getByText("Your bid: $1,250.50").waitFor();
    await price.fill("800");
    await page
      .getByLabel("Message to the hirer (optional)")
      .fill("I can start Monday.");
    // The commit button names exactly the amount that is serialized.
    await page
      .getByRole("button", { name: "Send application for $800.00" })
      .click();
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

    // C19 (J9): bare /offers is Sent; both folders load and count independently.
    await page.goto(site + "/offers");
    await page.getByRole("heading", { name: "Paint a hallway" }).waitFor();
    const folderTab = (name) =>
      page
        .getByRole("navigation", { name: "Offer folders" })
        .getByRole("link", {
          name,
        });
    assert.equal(
      await folderTab("Sent (1)").getAttribute("aria-current"),
      "page",
    );
    // Received failed first while Sent answered late: neither overwrote the other.
    await folderTab("Received").click();
    await page.waitForURL(site + "/offers?tab=received");
    await page.getByText("Received offers could not load.").waitFor();
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByRole("heading", { name: "Fit a sliding door" }).waitFor();
    await folderTab("Received (1)").waitFor();
    await folderTab("Sent (1)").waitFor();
    const receivedReads = () =>
      calls.filter((c) => c.path === "/api/jobs/offers/received").length;
    const before = receivedReads();
    await page.getByRole("button", { name: "Accept offer" }).dblclick();
    // The dedicated accept endpoint returns the project; open exactly that one.
    await page.waitForURL(site + "/my-jobs/" + projectId);
    assert.ok(receivedReads() > before, "Revalidated before accepting");
    assert.equal(
      calls.filter((c) => c.path.endsWith(`/offers/${offerIds[0]}/accept`))
        .length,
      1,
      "One accept for a double click",
    );
    assert.ok(
      !calls.some(
        (c) => c.path.endsWith("/status") && c.path.includes("/offers/"),
      ),
    );
    await page.goto(site + "/offers?tab=received");
    await page.getByRole("link", { name: "Open my jobs" }).first().waitFor();
    await page.goto(site + "/offers?tab=sent");
    await page.reload();
    await page.getByRole("heading", { name: "Paint a hallway" }).waitFor();
    await audit(page);
    await page.getByRole("button", { name: "Withdraw offer" }).click();
    await page.getByText("You haven’t sent any offers.").waitFor();
    console.log(
      "PASS C19 bare /offers opens Sent, independent folder counts, retry, accept opens the returned project and withdraw",
    );

    // C20 lists (J27: distinct folders with counts) and C21 worker lifecycle step.
    await page.goto(site + "/my-jobs");
    await page
      .getByRole("heading", { name: "Build oak bookshelves" })
      .waitFor();
    await page.getByText("Payment: Not paid · Started Dec 1, 2026").waitFor();
    await page.getByRole("link", { name: "Active (1)" }).waitFor();
    await page.getByRole("link", { name: "Completed (1)" }).click();
    await page.getByRole("heading", { name: "Old table repair" }).waitFor();
    await page
      .getByText("Payment: Paid · Started Dec 1, 2026 · Ended Dec 10, 2026")
      .waitFor();
    assert.equal(
      await page.getByRole("heading", { name: "Declined fit-out" }).count(),
      0,
      "Declined work is not completed work",
    );
    await page.getByRole("link", { name: "Declined or cancelled (2)" }).click();
    await page.getByRole("heading", { name: "Declined fit-out" }).waitFor();
    await page.getByRole("heading", { name: "Cancelled paint job" }).waitFor();
    await page.getByRole("link", { name: "Active (1)" }).click();
    await audit(page);
    await page.getByRole("link", { name: "Open project" }).click();
    await page.waitForURL(site + "/my-jobs/" + projectId);
    // Detail: the API's payment flag, description, start date and counterpart.
    await page.getByText("Payment · Not paid").waitFor();
    await page.getByText("Started · Dec 1, 2026").waitFor();
    await page.getByText(content).first().waitFor();
    assert.equal(
      await page
        .getByRole("link", { name: "Nour Hassan" })
        .getAttribute("href"),
      "/profile/" + hirer,
    );
    assert.equal(
      await page.getByText("Only the platform can verify payment.").count(),
      0,
    );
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
    await page.getByText("Worker · Amr Salem").waitFor();
    await page.goto(site + "/job/" + jobId);
    await page.getByRole("link", { name: "View applicants" }).click();
    await page.waitForURL(site + `/job/${jobId}/applications`);
    await page.getByText("I can start Monday.").waitFor();
    await audit(page);
    // J8 comparison: bid order, budget difference, profile link, unreadable status.
    const names = () => page.locator("article b[id^=app-]").allInnerTexts();
    assert.deepEqual(await names(), ["Amr Salem", "Laila Adel", "Omar Nabil"]);
    await page.getByRole("button", { name: "Highest bid" }).click();
    assert.equal((await names())[0], "Omar Nabil");
    await page.getByText("$100.00 (12%) over budget").waitFor();
    await page.getByText("$50.00 (6%) under budget").first().waitFor();
    assert.equal(
      await page.getByRole("link", { name: "Amr Salem" }).getAttribute("href"),
      "/profile/" + worker,
    );
    const laila = page.getByRole("article", { name: "Laila Adel" });
    await laila.getByText("Status unavailable").waitFor();
    assert.equal(await laila.getByRole("button").count(), 0);
    const decisions = () =>
      calls.filter(
        (c) => c.m === "PATCH" && c.path.startsWith("/api/jobs/applications/"),
      );
    // Rejection needs confirmation; keeping the application sends nothing.
    const omar = page.getByRole("article", { name: "Omar Nabil" });
    await omar.getByRole("button", { name: "Reject application" }).click();
    await omar.getByRole("button", { name: "Keep application" }).click();
    assert.equal(decisions().length, 0);
    // Stale row: the server rejected Omar elsewhere; the confirmed click revalidates and stops.
    state.omarRejected = true;
    await omar.getByRole("button", { name: "Reject application" }).click();
    await omar.getByRole("button", { name: "Reject", exact: true }).click();
    await page
      .getByText(
        "This application changed since the list loaded. Its latest status is shown.",
      )
      .waitFor();
    await omar.getByText("Rejected").waitFor();
    assert.equal(decisions().length, 0, "No decision on a stale row");
    // Hire once for a double click, then open the project the API returned.
    const reads = calls.filter((c) => c.path.endsWith("/applications")).length;
    await page.getByRole("button", { name: "Hire Amr" }).dblclick();
    await page.waitForURL(site + "/my-jobs/" + projectId);
    assert.equal(decisions().length, 1, "One hire for a double click");
    assert.ok(
      calls.filter((c) => c.path.endsWith("/applications")).length > reads,
      "Revalidated before hiring",
    );
    await page.goto(site + `/job/${jobId}/applications`);
    await page.getByRole("link", { name: "Open project" }).waitFor();
    console.log(
      "PASS C21 hirer approval; C10 owner comparison, confirmed reject, stale-row guard and single hire into the returned project",
    );
    await page.goto(site + "/jobs");
    await page
      .getByRole("link", { name: "Build oak bookshelves", exact: true })
      .waitFor();
    // J33: the editor starts from the exact 450-character location and an
    // unrelated budget edit sends only the budget.
    state.longArea = true;
    await page.goto(site + `/job-postings/${jobId}/edit`);
    await page.getByLabel("Budget (USD)").fill("0");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page
      .getByText("Enter an amount from $1.00 to $1,000,000.00.")
      .waitFor();
    assert.equal(await page.getByLabel("Location").inputValue(), longArea);
    await page.getByLabel("Budget (USD)").fill("12,50");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByText("Use a dot for cents, like 12.50.").waitFor();
    await page.getByLabel("Budget (USD)").fill("900");
    await page.getByText("Budget: $900.00").waitFor();
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL(site + "/job/" + jobId);
    const patches = calls.filter(
      (c) => c.m === "PATCH" && c.path === "/api/jobpostings/" + jobId,
    );
    assert.equal(patches.length, 1, "Refused budgets were never sent");
    assert.deepEqual(patches[0].body, { budget: 900 });
    state.longArea = false;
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
