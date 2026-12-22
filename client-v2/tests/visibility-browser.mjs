// #413 L1, L2, L8 and judge-3 §4 in a production build: the judge's surfaces.cjs and budget.cjs
// counterexamples (judge3-scratch/surfaces.log, budget.log) as committed regressions.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const jobA = {
  id: "6b6b6b6b-1111-4222-8333-444455550001",
  title: "Proof marker walnut bench",
  content:
    "A bench job whose visibility changes while a reader still has it cached.",
  author: {
    id: "8f5a6c1e-1b2c-4d3e-8f90-123456789abe",
    firstName: "Mona",
    lastName: "Adel",
  },
  budget: 12.5,
  area: "Maadi",
  upvotes: 0,
  downvotes: 0,
  comments: 0,
};
const postA = {
  id: "6b6b6b6b-1111-4222-8333-444455550002",
  title: "Proof marker question about linseed oil",
  content: "Does boiled linseed oil darken pine?",
  author: { firstName: "Dina", lastName: "Fathy" },
  upvotes: 2,
  downvotes: 0,
  comments: 0,
  medias: [],
};
const otherJob = "6b6b6b6b-1111-4222-8333-444455550003";
const sample = (i) => ({
  ...jobA,
  id: "6b6b6b6b-2222-4222-8333-" + String(i).padStart(12, "0"),
  title: "Job sample " + i,
});
const many = Array.from({ length: 100 }, (_, i) => sample(i));

function defer() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

/** Rendered document text and head, without the original document's inline Flight scripts. */
async function rendered(page) {
  return page.evaluate(() => {
    const copy = document.documentElement.cloneNode(true);
    for (const script of copy.querySelectorAll("script")) script.remove();
    return copy.outerHTML;
  });
}

/**
 * @param setServer installs a handler for the Next server's anonymous API reads (returns true
 *   when it answered).
 */
export async function visibilityFlow({ browser, site, origin, setServer }) {
  // The Next server's reads: the showcase feeds and the server-side proofs.
  const server = { public: true, delay: 0, wrongParent: false, reads: [] };
  setServer((req, res) => {
    const url = req.url;
    const send = async (code, body) => {
      if (server.delay && url.endsWith("/comments")) await delay(server.delay);
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url === "/api/jobpostings/feed" || url === "/api/posts/feed")
      server.reads.push(url);
    if (url === "/api/jobpostings/feed")
      return (
        send(200, { jobPostings: [jobA], pageInfo: { hasNextPage: false } }),
        true
      );
    if (url === "/api/posts/feed")
      return (
        send(200, { posts: [postA], pageInfo: { hasNextPage: false } }),
        true
      );
    if (url === "/api/jobpostings/" + jobA.id) return (send(200, jobA), true);
    if (url === "/api/posts/" + postA.id) return (send(200, postA), true);
    if (url === `/api/jobPostings/${jobA.id}/comments`)
      return (
        send(
          server.public ? 200 : 403,
          server.wrongParent
            ? [
                {
                  id: otherJob,
                  jobPostingId: otherJob,
                  content: "Different job",
                },
              ]
            : [],
        ),
        true
      );
    if (url === `/api/posts/${postA.id}/comments`)
      return (send(server.public ? 200 : 403, []), true);
    return false;
  });

  const ctx = await browser.newContext({ serviceWorkers: "block" });
  // The browser's reads. `proof(kind, id)` answers each anonymous visibility read.
  const allow = () => ({ status: 200, body: [] });
  let proof = allow;
  const sent = [];
  let searches = 0;
  let running = 0;
  let peak = 0;
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === site) return route.continue();
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    const reply = (json, status = 200, headers = {}) =>
      route.fulfill({
        status,
        json,
        headers: {
          "Access-Control-Allow-Origin": site,
          "Access-Control-Expose-Headers": "Retry-After",
          ...headers,
        },
      });
    const check = path.match(/^\/api\/(posts|jobPostings)\/([^/]+)\/comments$/);
    if (check && req.method() === "GET") {
      const call = {
        kind: check[1] === "posts" ? "post" : "job",
        id: check[2],
        sent: Date.now(),
      };
      sent.push(call);
      running++;
      peak = Math.max(peak, running);
      try {
        const answer = await proof(call.kind, call.id, call);
        call.status = answer.status;
        call.done = Date.now();
        return await reply(answer.body ?? {}, answer.status, answer.headers);
      } finally {
        running--;
      }
    }
    if (path === "/api/jobpostings/feed")
      return reply({ jobPostings: [jobA], pageInfo: { hasNextPage: false } });
    if (path === "/api/posts/feed")
      return reply({ posts: [postA], pageInfo: { hasNextPage: false } });
    if (path === "/api/search/jobs") {
      searches++;
      return reply(
        url.searchParams.get("query") === "full"
          ? many
          : [{ ...jobA, title: jobA.title + " " + searches }],
      );
    }
    if (path === "/api/jobpostings/suggested")
      return reply([
        {
          jobPostingId: jobA.id,
          title: jobA.title,
          area: jobA.area,
          budget: jobA.budget,
          authorName: "Mona Adel",
        },
      ]);
    if (path === "/api/jobpostings/" + jobA.id) return reply(jobA);
    if (path === "/api/posts/" + postA.id) return reply(postA);
    if (/\/(suggested|similar|top-reputation)$/.test(path)) return reply([]);
    return reply({}, 404);
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const checks = (id) => sent.filter((c) => c.id === id).length;
  const about = async () => {
    await page.locator('header a[href="/AboutUs"]:visible').first().click();
    await page.waitForURL("**/AboutUs");
  };
  /** The marker never appears while `until` is pending (no stale flash). */
  async function absentWhile(text, until, label) {
    let settled = false;
    until.then(() => (settled = true));
    for (let i = 0; i < 6 && !settled; i++) {
      assert.ok(
        !(await rendered(page)).includes(text),
        label + ": stale flash",
      );
      await delay(100);
    }
  }

  try {
    // L1: the landing and community showcases after Back (judge surfaces.log:6-11), with held,
    // denied and allowed answers. L8: the same 12.50 reads $12.50 on every surface.
    for (const path of ["/", "/home"]) {
      server.public = true;
      proof = allow;
      await page.goto(site + path, { waitUntil: "load" });
      await page.getByRole("link", { name: jobA.title }).first().waitFor();
      await page.getByText("Maadi · $12.50").first().waitFor();
      assert.doesNotMatch(await page.locator("body").innerText(), /\$13\b/);
      if (path === "/")
        await page.getByRole("link", { name: postA.title }).first().waitFor();
      await page.evaluate(() => (window.sameDocument = 1));
      await about();
      server.public = false;
      const held = defer();
      proof = () => held.promise.then(() => ({ status: 403 }));
      const before = checks(jobA.id);
      await page.goBack();
      await page.waitForURL(site + path);
      await absentWhile(jobA.title, held.promise, path + " held");
      assert.ok(
        checks(jobA.id) > before,
        path + ": the restored showcase was not proven",
      );
      held.resolve();
      await delay(400);
      assert.equal(
        await page.evaluate(() => window.sameDocument),
        1,
        path + " soft",
      );
      const html = await rendered(page);
      assert.ok(!html.includes(jobA.title), path + " denied job restored");
      if (path === "/")
        assert.ok(!html.includes(postA.title), path + " denied post restored");
      // Cold requests agree.
      assert.ok(
        !(await (await fetch(site + path)).text()).includes(jobA.title),
      );
      // Allowed again: the next restoration shows it only after its own check.
      server.public = true;
      proof = allow;
      await page.goto(site + path, { waitUntil: "load" });
      await page.getByRole("link", { name: jobA.title }).first().waitFor();
      await about();
      const again = checks(jobA.id);
      await page.goBack();
      await page.getByRole("link", { name: jobA.title }).first().waitFor();
      assert.ok(
        checks(jobA.id) > again,
        path + ": shown without a fresh check",
      );
    }
    console.log(
      "PASS L1 showcase restoration on / and /home: held, denied and allowed checks, no stale flash; L8 $12.50",
    );

    // L1: repeated, filtered and retried searches (judge surfaces.log:12-14).
    proof = allow;
    searches = 0;
    await page.goto(site + "/search/jobs?query=oak", { waitUntil: "load" });
    await page.getByText(jobA.title + " 1").waitFor();
    const box = page.locator("main form[role=search] input[type=search]");
    const attempt = async (act, label) => {
      const held = defer();
      proof = () => held.promise.then(() => ({ status: 403 }));
      const before = sent.length;
      const searchesBefore = searches;
      await act();
      for (let i = 0; i < 50 && searches === searchesBefore; i++)
        await delay(50);
      assert.ok(searches > searchesBefore, label + ": no new search");
      await absentWhile("Proof marker", held.promise, label);
      held.resolve();
      await page.getByText(/^0 results for/).waitFor();
      assert.ok(
        sent.length > before,
        label + ": result shown on an earlier proof",
      );
      assert.ok(!(await rendered(page)).includes("Proof marker"), label);
    };
    await attempt(async () => {
      await box.fill("pine");
      await box.press("Enter");
      await page.waitForURL(site + "/search/jobs?query=pine");
    }, "new query");
    await attempt(() => box.press("Enter"), "resubmitted query");
    await attempt(async () => {
      await page.getByLabel("Remote only").check();
      await page.getByRole("button", { name: "Apply filters" }).click();
      await page.waitForURL(/isRemote=true/);
    }, "filtered query");
    // Public again: the retry shows the newest result after its own proof.
    proof = allow;
    await box.press("Enter");
    await page.getByText(/^Proof marker walnut bench \d+$/).waitFor();
    console.log(
      "PASS L1 search: new, resubmitted, filtered and retried attempts each need a fresh proof",
    );

    // L2: a guest thread denial on the hydrated document (judge surfaces.log:15) on both job
    // aliases; a transient failure is not a denial; checking again recovers.
    // #413 (CI run 50904085006): the denial must replace the whole document in one commit. It
    // once rendered inside it first, beside the still-present heading, title and metadata.
    // Every DOM state from the first byte on is checked, not only the settled one.
    await page.addInitScript((title) => {
      window.denialInside = [];
      new MutationObserver(() => {
        if (!document.body) return;
        // Rendered text only: the document's inline Flight scripts are not on screen.
        let text = "";
        const walk = document.createTreeWalker(
          document.body,
          NodeFilter.SHOW_TEXT,
        );
        for (let node = walk.nextNode(); node; node = walk.nextNode())
          if (!node.parentElement?.closest("script,style,template"))
            text += node.data + "\n";
        if (!text.includes("is restricted.")) return;
        const where = [
          text.includes(title) && "body",
          document.title.includes(title) && "title",
          [...document.querySelectorAll("meta")].some((m) =>
            m.content?.includes(title),
          ) && "meta",
        ].filter(Boolean);
        if (where.length) window.denialInside.push(where.join("+"));
      }).observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
    }, jobA.title);
    for (const doc of ["/job/" + jobA.id, "/jobs/" + jobA.id]) {
      server.public = true;
      proof = () => ({ status: 403 });
      await page.goto(site + doc, { waitUntil: "load" });
      await page
        .locator('section[aria-labelledby="proof-title"]')
        .getByText("This job is restricted.")
        .waitFor();
      assert.deepEqual(
        await page.evaluate(() => window.denialInside),
        [],
        doc + " denial rendered inside the document",
      );
      await page.waitForFunction(
        () => document.title === "Job unavailable · ExpertBridge",
      );
      assert.ok(
        !(await rendered(page)).includes(jobA.title),
        doc + " body, title or card",
      );
      proof = allow;
      await page.getByRole("button", { name: "Check again" }).click();
      await page.getByRole("heading", { level: 1, name: jobA.title }).waitFor();
      await page.waitForFunction(
        (t) => document.title.startsWith(t),
        jobA.title,
      );
      proof = () => ({ status: 503, headers: { "Retry-After": "0" } });
      await page.goto(site + doc, { waitUntil: "load" });
      await page.getByRole("heading", { level: 1, name: jobA.title }).waitFor();
      await delay(600);
      assert.equal(
        await page.getByText("This job is restricted.").count(),
        0,
        doc + " transient",
      );
      assert.ok(
        await page
          .getByRole("heading", { level: 1, name: jobA.title })
          .isVisible(),
      );
    }
    proof = allow;
    console.log(
      "PASS L2 hydrated job document on both aliases: thread denial withholds body and title; transient kept; recovery",
    );

    // L2: proofs are validated like the server's (judge surfaces.log:16-17).
    for (const [label, body] of [
      [
        "wrong-parent array",
        [{ id: otherJob, jobPostingId: otherJob, content: "Different job" }],
      ],
      [
        "malformed nested row",
        [
          {
            id: otherJob,
            jobPostingId: jobA.id,
            content: "Root",
            replies: [
              { id: otherJob, jobPostingId: otherJob, content: "Elsewhere" },
            ],
          },
        ],
      ],
    ]) {
      proof = () => ({ status: 200, body });
      await page.goto(site + "/jobs", { waitUntil: "load" });
      await page
        .getByText("1 job could not be confirmed as public, so it is hidden.")
        .waitFor();
      assert.ok(!(await rendered(page)).includes(jobA.title), label);
      assert.equal(
        await page.getByText("You’ve seen every open job.").count(),
        0,
        label,
      );
    }
    proof = allow;
    // The list's notice (and the side column's, which lists the same job) offer a retry.
    for (const retry of await page
      .getByRole("button", { name: "Try again" })
      .all())
      await retry.click();
    await page
      .getByRole("link", { name: jobA.title, exact: true })
      .first()
      .waitFor();
    await page.getByText("$12.50").first().waitFor();
    server.wrongParent = true;
    assert.equal((await fetch(site + "/job/" + jobA.id)).status, 502);
    server.wrongParent = false;
    console.log(
      "PASS L2 proof validation: wrong-parent and malformed nested rows hidden and retryable, cold 502",
    );

    // §4 (judge budget.log): 100 results; the API allows 30 anonymous reads per window, then
    // answers 429 with Retry-After. Scaled to a 3-second window.
    const windowMs = 3000;
    let windowStart = 0;
    let used = 0;
    const limited = [];
    proof = async () => {
      const now = Date.now();
      if (now - windowStart >= windowMs) {
        windowStart = now;
        used = 0;
      }
      await delay(20);
      if (++used > 30) {
        const after = Math.max(
          1,
          Math.ceil((windowStart + windowMs - now) / 1000),
        );
        limited.push({ at: Date.now(), after });
        return {
          status: 429,
          body: {},
          headers: { "Retry-After": String(after) },
        };
      }
      return { status: 200, body: [] };
    };
    sent.length = 0;
    peak = 0;
    // The page's own view: when it issued each check and when it received each 429.
    const issued = [];
    const received = [];
    const isCheck = (url) => /\/comments$/.test(new URL(url).pathname);
    page.on("request", (r) => {
      if (r.method() === "GET" && isCheck(r.url())) issued.push(Date.now());
    });
    page.on("response", async (r) => {
      if (r.status() === 429 && isCheck(r.url()))
        received.push({
          at: Date.now(),
          after: Number(await r.headerValue("retry-after")),
        });
    });
    await page.goto(site + "/search/jobs?query=full", { waitUntil: "load" });
    await page.getByText("Showing 10 results for “full”").waitFor();
    await delay(800);
    // Only the first viewport and a short lookahead are checked (was: 100 browser checks).
    assert.equal(sent.length, 15, "initial checks");
    assert.equal(await page.locator("main article").count(), 10);
    assert.doesNotMatch(
      await page.locator("main").innerText(),
      /closest matches|100 results/,
    );
    const started = Date.now();
    while ((await page.locator("main article").count()) < 100) {
      assert.ok(Date.now() - started < 90_000, "progressive reveal stalled");
      const more = page.getByRole("button", { name: "Show more results" });
      if (await more.isVisible()) await more.click().catch(() => undefined);
      const retry = page.getByRole("button", { name: "Try again" }).first();
      if ((await retry.isVisible()) && !(await retry.getAttribute("aria-busy")))
        await retry.click().catch(() => undefined);
      await delay(250);
    }
    assert.deepEqual(
      await page.locator("main article h2").allInnerTexts(),
      many.map((j) => j.title),
      "all 100, in order",
    );
    await page
      .getByText("100 results for “full” (the 100 closest matches)")
      .waitFor();
    assert.ok(limited.length > 0, "the budget was reached");
    assert.ok(peak <= 4, "at most four checks at once");
    assert.equal(
      sent.length,
      100 + limited.length,
      "one check per row plus throttled retries",
    );
    // From the moment the page received a 429 until its Retry-After passed, it issued no check.
    // (100 ms: a check started by another answer the page handled first, and event latency.)
    assert.equal(received.length, limited.length);
    for (const { at, after } of received) {
      const early = issued.filter(
        (t) => t > at + 100 && t < at + after * 1000 - 150,
      );
      assert.deepEqual(
        early.map((t) => t - at),
        [],
        "checked during Retry-After",
      );
    }
    console.log(
      `PASS §4 budget: 100 results under a 30-per-window budget — 15 initial checks, ${limited.length} throttled, Retry-After honoured, all 100 in order`,
    );

    // §4: the landing showcase streams; /home's side column never reads the post feed.
    server.public = true;
    server.delay = 1200;
    for (const path of ["/", "/home"]) {
      const t0 = Date.now();
      const res = await fetch(site + path);
      const first = Date.now() - t0;
      const body = await res.text();
      const full = Date.now() - t0;
      assert.ok(
        first < 700,
        `${path}: headers after ${first} ms waited for the proofs`,
      );
      assert.ok(full >= 1100, `${path}: ${full} ms`);
      assert.ok(body.includes(jobA.title), path + " streamed showcase");
    }
    server.delay = 0;
    server.reads = [];
    await (await fetch(site + "/home")).text();
    assert.deepEqual(
      server.reads,
      ["/api/jobpostings/feed"],
      "/home server reads",
    );
    console.log(
      "PASS §4 streaming: / and /home send headers before the showcase proofs; /home skips the post feed",
    );
    assert.deepEqual(errors, []);
  } finally {
    setServer(null);
    await ctx.close();
  }
}
