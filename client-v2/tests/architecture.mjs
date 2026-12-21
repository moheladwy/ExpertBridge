import assert from "node:assert/strict";
import { audit } from "./a11y.mjs";
import { profileDocs } from "./profiles-browser.mjs";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const id = "424dc474-4537-4064-95d8-798dc2c80575";
const path = "/posts/" + id;
const site = "http://127.0.0.1:3471";
const origin = "http://127.0.0.1:3472";
const who = {
  firstName: "Amr",
  lastName: "Salem",
  userId: "hidden-identity",
  email: "private@example.invalid",
};
const post = {
  id,
  author: who,
  title: "What finish brings out the grain in oak?",
  content:
    "I sanded back a family dining table. I want a natural finish that can handle hot plates without turning yellow.",
  upvotes: 39,
  downvotes: 1,
  isUpvoted: true,
  medias: [{ url: "private-object" }],
};
const comments = [
  {
    id: id.slice(0, -1) + "7",
    postId: id,
    author: { ...who, firstName: "Dina", lastName: "Fathy" },
    content: "Test a water-based finish on the underside first.",
    replies: [
      {
        id: id.slice(0, -1) + "8",
        postId: id,
        author: who,
        content: "How long should I let it cure?",
      },
    ],
  },
];
let commentStatus;
let status = 200,
  requests = [];
const job = {
  id,
  title: "Build oak bookshelves",
  content:
    "Two oak units, each ninety centimetres wide, with materials, finishing and installation included.",
  author: { ...who, id: "8f5a6c1e-1b2c-4d3e-8f90-123456789abc" },
  budget: 850,
  area: "Maadi, Cairo",
  upvotes: 0,
  downvotes: 0,
  comments: 0,
};
const api = createServer((req, res) => {
  requests.push({ url: req.url, headers: req.headers });
  // Public profile document (C14) for the W5 browser flow; includes private fields the page must drop.
  const doc = profileDocs[req.url.replace("/api/profiles/", "")];
  if (req.url.startsWith("/api/profiles/") && doc) {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(doc));
  }
  // Public job documents (C08/C09) for the W4 browser flow.
  if (
    req.url === "/api/jobpostings/" + id ||
    req.url === `/api/jobPostings/${id}/comments`
  ) {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(req.url.endsWith("/comments") ? [] : job));
  }
  const isComment = req.url === "/api" + path + "/comments";
  res.writeHead(
    isComment
      ? (commentStatus ?? status)
      : req.url === "/api" + path
        ? status
        : 404,
    {
      "Content-Type": "application/json",
    },
  );
  res.end(JSON.stringify(isComment ? comments : post));
});
assert.ok(
  existsSync("src/app/posts/[postId]/page.tsx"),
  "C04 has no App Router page",
);
api.listen(3472, "127.0.0.1");
await once(api, "listening");
const next = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", "3471"],
  {
    env: {
      ...process.env,
      SERVER_API_URL: origin,
      SITE_ORIGIN: "https://staging.example.invalid",
    },
    stdio: "inherit",
  },
);
let browser;
try {
  for (let i = 0; i < 60; i++) {
    if (next.exitCode !== null) throw Error("Next exited");
    try {
      await fetch(site + "/health");
      break;
    } catch {
      await delay(200);
    }
  }
  browser = await chromium.launch();
  // C23 must be a directly accessible, server-rendered public document.
  const about = await browser.newPage({ javaScriptEnabled: false });
  const aboutResponse = await about.goto(site + "/AboutUs");
  assert.equal(aboutResponse.status(), 200, "C23 must return HTTP 200");
  assert.equal(
    await about.locator("h1").innerText(),
    "A place for both sides of the job.",
  );
  assert.match(await about.title(), /About.*ExpertBridge/i);
  // Legacy paths were case-insensitive: variants redirect once to the canonical spelling.
  for (const [variant, canonical] of [
    ["/aboutus", "/AboutUs"],
    ["/ABOUTUS?ref=x", "/AboutUs?ref=x"],
    ["/Privacy-Policy", "/privacy-policy"],
    ["/Login?returnTo=%2Fjobs", "/login?returnTo=%2Fjobs"],
  ]) {
    const r = await fetch(site + variant, { redirect: "manual" });
    assert.equal(r.status, 307, variant);
    assert.equal(r.headers.get("location"), canonical, variant);
  }
  for (const canonical of ["/AboutUs", "/privacy-policy", "/login"])
    assert.equal(
      (await fetch(site + canonical, { redirect: "manual" })).status,
      200,
      canonical,
    );
  await about.close();
  const page = await browser.newPage({
    javaScriptEnabled: false,
    userAgent: "Twitterbot/1.0",
    extraHTTPHeaders: {
      Authorization: "Bearer synthetic",
      Cookie: "example=untrusted",
    },
  });
  const res = await page.goto(site + path);
  assert.equal(res.status(), 200);
  assert.match(res.headers()["cache-control"], /no-store/);
  assert.equal(await page.locator("h1").innerText(), post.title);
  assert.ok(
    (await page.locator("body").innerText()).includes(
      comments[0].replies[0].content,
    ),
  );
  assert.equal(
    await page.locator("head link[rel=canonical]").getAttribute("href"),
    "https://staging.example.invalid" + path,
  );
  assert.equal(
    await page
      .locator('head meta[property="og:title"]')
      .getAttribute("content"),
    post.title,
  );
  assert.match(
    await page.locator("meta[name=robots]").first().getAttribute("content"),
    /noindex/,
  );
  assert.doesNotMatch(
    await res.text(),
    /hidden-identity|private@example|private-object|isUpvoted|untrusted|synthetic/,
  );
  // The side column may read the anonymous feeds; the post itself is read once per resource.
  assert.deepEqual(
    requests
      .map((r) => r.url)
      .filter((u) => u.startsWith("/api" + path))
      .sort(),
    ["/api" + path, "/api" + path + "/comments"],
  );
  for (const r of requests)
    assert.ok(
      r.url.startsWith("/api" + path) ||
        ["/api/posts/feed", "/api/jobpostings/feed"].includes(r.url),
      r.url,
    );
  for (const r of requests) {
    assert.equal(r.headers.authorization, undefined);
    assert.equal(r.headers.cookie, undefined);
  }
  console.log(
    "PASS guest HTML, metadata, projections, anonymous requests, one read per resource",
  );
  const projectPath = "/my-jobs/" + id;
  const protectedResponse = await fetch(site + projectPath);
  assert.equal(
    protectedResponse.status,
    200,
    "C21 must serve a generic document",
  );
  const protectedHTML = await protectedResponse.text();
  assert.match(protectedHTML, /noindex/);
  assert.doesNotMatch(
    protectedHTML,
    /private-object|hidden-identity|Build oak bookshelves|staging-only-driver/,
  );
  const ui = await browser.newPage();
  const errors = [];
  ui.on("pageerror", (err) => errors.push(err.message));
  const codes = {
    "/": "C01",
    "/privacy-policy": "C22",
    "/AboutUs": "C23",
    "/login": "C24",
    "/signup": "C25",
  };
  for (const [route, title] of [
    ["/", "Who knows how to build this?"],
    ["/privacy-policy", "Privacy Policy"],
    ["/AboutUs", "A place for both sides of the job."],
    ["/login", "Welcome back"],
    ["/home", "Community"],
    ["/jobs", "Find work"],
    ["/search/p?query=oak", "Search"],
    ["/signup", "Create your account"],
    [path, post.title],
    [projectPath, "Project chat"],
  ]) {
    await ui.goto(site + route, { waitUntil: "load" });
    // Prefetches of routes delivered in W3–W5 return a streamed 404 that never idles; wait for load instead.
    assert.equal(await ui.locator("h1").innerText(), title);
    if (route === projectPath && process.env.W1_FIXTURES === "1")
      await ui.getByLabel("Email address").waitFor();
    for (const colorScheme of ["light", "dark"]) {
      await ui.emulateMedia({ colorScheme });
      for (const width of [320, 375, 767, 768, 1023, 1024, 1280]) {
        await ui.setViewportSize({ width, height: 900 });
        await ui.evaluate(() => document.fonts.ready);
        assert.equal(
          await ui.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
          `${route} ${colorScheme} ${width}`,
        );
        if ([375, 768, 1280].includes(width)) await audit(ui);
        if (process.env.W1_SCREENSHOTS && [375, 768, 1280].includes(width))
          await ui.screenshot({
            path: `${process.env.W1_SCREENSHOTS}/${route === path ? "C04" : route === projectPath ? "C21" : codes[route]}-${colorScheme}-${width}.png`,
            fullPage: true,
          });
      }
    }
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS C01, C02, C04, C07, C15, C21–C25 at seven widths in two themes",
  );
  if (process.env.W1_FIXTURES === "1")
    await (
      await import("./project-browser.mjs")
    ).projectFlow(browser, site, origin, id);
  if (process.env.W1_FIXTURES === "1")
    await (
      await import("./account-browser.mjs")
    ).accountFlow(browser, site, origin, id);
  if (process.env.W1_FIXTURES === "1")
    await (
      await import("./posts-browser.mjs")
    ).postsFlow(browser, site, origin, id);
  if (process.env.W1_FIXTURES === "1")
    await (
      await import("./jobs-browser.mjs")
    ).jobsFlow(browser, site, origin, id);
  if (process.env.W1_FIXTURES === "1")
    await (
      await import("./profiles-browser.mjs")
    ).profilesFlow(browser, site, origin, id);
  if (process.env.W1_FIXTURES === "1")
    await (
      await import("./notifications-browser.mjs")
    ).notificationsFlow(browser, site, origin, id);
  if (process.env.W1_FIXTURES === "1")
    await (
      await import("./parity-browser.mjs")
    ).parityFlow(browser, site, origin, id);
  if (process.env.W1_FIXTURES === "1") {
    const flows = await import("./continuity-browser.mjs");
    await flows.continuityFlow(browser, site, origin, id);
    await flows.discussionFlow(browser, site, origin, id);
  }
  await ui.goto(site + path, { waitUntil: "load" });
  await ui.goto(site + projectPath, { waitUntil: "load" });
  requests = [];
  for (const unknown of [
    "/posts/not-an-id",
    "/posts/not-an-id/edit",
    "/feed/not-an-id",
    "/unknown",
  ])
    assert.equal((await fetch(site + unknown)).status, 404, unknown);
  // C03 is a literal route, never a post ID, and serves only a private shell.
  const create = await fetch(site + "/posts/create");
  assert.equal(create.status, 200);
  const createHTML = await create.text();
  assert.match(createHTML, /noindex/);
  assert.doesNotMatch(createHTML, /Build oak bookshelves|hidden-identity/);
  assert.equal(requests.length, 0);
  commentStatus = 404;
  const removedDuringRead = await page.reload();
  assert.equal(removedDuringRead.status(), 404);
  // Dynamic 404 bodies require the hosting fallback; test:hosting runs its JS-off check.
  assert.ok(!(await page.content()).includes(post.title));
  commentStatus = undefined;
  status = 404;
  await ui.goBack({ waitUntil: "load" });
  assert.equal(await ui.locator("h1").innerText(), "Page not found");
  assert.ok(!(await ui.content()).includes(post.title));
  console.log("PASS removal between API reads and on history navigation");
  assert.equal((await page.reload()).status(), 404);
  const missing = await browser.newPage({ javaScriptEnabled: false });
  assert.equal((await missing.goto(site + "/unknown")).status(), 404);
  assert.deepEqual(await missing.locator("h1").allInnerTexts(), [
    "Page not found",
  ]);
  await missing.close();
  assert.ok(!(await page.content()).includes(post.title));
  for (const code of [403, 429, 503]) {
    status = code;
    const failure = await page.reload();
    assert.notEqual(failure.status(), 404);
    assert.ok(!(await page.content()).includes(post.title));
    assert.match(
      await page.locator("meta[name=robots]").first().getAttribute("content"),
      /noindex/,
    );
  }
  console.log("PASS missing, removed, denied, throttled and outage documents");
} finally {
  next.kill();
  api.close();
  api.closeAllConnections();
  await browser?.close();
}
