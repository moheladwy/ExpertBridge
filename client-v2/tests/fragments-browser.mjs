// J12/K8: discussion fragments on both parents and every alias. The full job matrix (four
// sorts, copy link, fragment focus) runs on /job/:id and /jobs/:id, and on every route a
// collapsed target revealed by its fragment is revealed and focused again when revisited
// (judge race.log:12-25: "same target revisit visible false").
import assert from "node:assert/strict";

const other = "8f5a6c1e-1b2c-4d3e-8f90-123456789a11";

/** Two roots: an older one with one reply and a newer, more upvoted one without replies. */
function threadRows(id, parentKey) {
  const root = id.slice(0, -1) + "7";
  const child = id.slice(0, -1) + "8";
  const late = id.slice(0, -1) + "6";
  const at = (h) => new Date(Date.now() - h * 3600_000).toISOString();
  const row = (cid, content, hours, upvotes, replies = []) => ({
    id: cid,
    [parentKey]: id,
    authorId: other,
    author: { id: other, firstName: "Dina", lastName: "Writer" },
    content,
    createdAt: at(hours),
    upvotes,
    downvotes: 0,
    replies,
  });
  return {
    root,
    child,
    late,
    rows: [
      row(root, "Root comment with a reply.", 30, 1, [
        row(child, "The reply inside the root.", 20, 0),
      ]),
      row(late, "Newer comment, more votes.", 1, 5),
    ],
  };
}

async function routeFlow(page, site, id, path, section, thread) {
  const { root, child, late } = thread;
  const scope = page.locator(`section[aria-labelledby=${section}]`);
  await page.goto(site + path + id);
  // The newer root exists only in the browser's read, so its arrival proves that read landed.
  await scope.locator("#comment-" + late).waitFor();
  const order = () =>
    scope
      .locator("article[id^=comment-]:not(.eb-nested)")
      .evaluateAll((nodes) => nodes.map((n) => n.id.replace("comment-", "")));
  if (path.startsWith("/job"))
    for (const [name, expected] of [
      ["Newest", [late, root]],
      ["Oldest", [root, late]],
      ["Most upvoted", [late, root]],
      ["Most replies", [root, late]],
    ]) {
      const sort = page.getByRole("button", { name, exact: true });
      await sort.click();
      assert.equal(await sort.getAttribute("aria-pressed"), "true");
      assert.deepEqual(await order(), expected, `${path} ${name}`);
    }
  const rootCard = page.locator("#comment-" + root);
  const target = page.locator("#comment-" + child);
  const visit = async (which) => {
    await page.evaluate((t) => {
      location.hash = "comment-" + t;
    }, child);
    await page
      .waitForFunction(
        (t) => document.activeElement?.id === "comment-" + t,
        child,
        { timeout: 3000 },
      )
      .catch(() => undefined);
    assert.equal(
      await target.isVisible(),
      true,
      `${path} ${which}: target not revealed`,
    );
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "comment-" + child,
      `${path} ${which}: target not focused`,
    );
  };
  await rootCard.getByRole("button", { name: "Hide 1 reply" }).click();
  assert.equal(await target.isVisible(), false);
  await visit("first visit");
  if (path.startsWith("/job")) {
    await rootCard.getByRole("button", { name: "Copy link" }).first().click();
    await rootCard.getByText("Link copied").first().waitFor();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      `${site}${path}${id}#comment-${root}`,
    );
  }
  // K8: collapse the revealed thread, leave the fragment, then return to the same target.
  await rootCard.getByRole("button", { name: "Hide 1 reply" }).click();
  assert.equal(await target.isVisible(), false);
  await page.evaluate((s) => {
    location.hash = s;
  }, section);
  await page.waitForFunction((s) => location.hash === "#" + s, section);
  await visit("revisit after collapse");
}

export async function fragmentsFlow(browser, site, origin, id) {
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: site,
  });
  const posts = threadRows(id, "postId");
  const jobs = threadRows(id, "jobPostingId");
  await ctx.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === site) return route.continue();
    if (url.origin !== origin) return route.abort();
    const send = (json, status = 200) =>
      route.fulfill({
        status,
        json,
        headers: { "Access-Control-Allow-Origin": site },
      });
    const p = url.pathname;
    if (p === `/api/posts/${id}/comments`) return send(posts.rows);
    if (p === `/api/jobPostings/${id}/comments`) return send(jobs.rows);
    if (p === `/api/posts/${id}`)
      return send({
        id,
        title: "What finish brings out the grain in oak?",
        content: "Natural finish please.",
        author: { id: other },
        upvotes: 1,
        downvotes: 0,
        comments: 3,
      });
    if (p.toLowerCase() === `/api/jobpostings/${id}`)
      return send({
        id,
        title: "Build oak bookshelves",
        content: "Two oak units.",
        author: { id: other, firstName: "Amr", lastName: "Salem" },
        budget: 850,
        area: "Maadi, Cairo",
        upvotes: 0,
        downvotes: 0,
        comments: 3,
      });
    if (/\/(suggested|similar|top-reputation)$/.test(p)) return send([]);
    return send({}, 404);
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    // Every route runs, so a failure names each parent and alias it affects.
    const failures = [];
    for (const [path, section, thread] of [
      ["/job/", "questions", jobs],
      ["/jobs/", "questions", jobs],
      ["/posts/", "replies", posts],
      ["/feed/", "replies", posts],
    ])
      await routeFlow(page, site, id, path, section, thread).catch((e) =>
        failures.push(e.message.split("\n")[0]),
      );
    assert.deepEqual(failures, []);
    assert.deepEqual(errors, []);
    console.log(
      "PASS J12/K8 job matrix (four sorts, copy link, focus) on /job and /jobs; fragment revisit after collapse on /job, /jobs, /posts and /feed",
    );
  } finally {
    await ctx.close();
  }
}
