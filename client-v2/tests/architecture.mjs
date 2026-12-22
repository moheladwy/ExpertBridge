import assert from "node:assert/strict";
import { audit } from "./a11y.mjs";
import { profileDocs } from "./profiles-browser.mjs";
import { visibilityFlow } from "./visibility-browser.mjs";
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
// J23/J31 visibility checks: job question status and unreadable (malformed) bodies.
let jobCommentStatus = 200,
  malformed = new Set(),
  dropped = new Set();
// Documents created by a browser flow, served to the Next server's anonymous reads.
const overrides = new Map();
// K5: a job and a post whose public visibility is revoked between visits.
const k5Job = {
  id: "5a5a5a5a-1111-4222-8333-444455556666",
  title: "Revocable walnut cabinet",
  content:
    "A cabinet job whose visibility is revoked while a reader still has it cached.",
  author: {
    firstName: "Mona",
    lastName: "Adel",
    id: "8f5a6c1e-1b2c-4d3e-8f90-123456789abd",
  },
  budget: 640,
  area: "Heliopolis, Cairo",
  upvotes: 0,
  downvotes: 0,
  comments: 0,
};
const k5Post = {
  ...post,
  id: "5a5a5a5a-1111-4222-8333-444455557777",
  title: "Revocable question about walnut oil",
  medias: [],
};
let k5 = false,
  k5Public = true;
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
// A browser flow may answer the Next server's reads itself (tests/visibility-browser.mjs).
let serverHook = null;
// Local iteration switches; CI sets neither and runs every section unthrottled.
//   W1_ONLY=project,revocation   run only the named sections (names: widths, project, account,
//                                posts, jobs, profiles, notifications, parity, continuity,
//                                return-here, media, feed, fragments, revocation, visibility);
//                                the server checks, guest HTML and documents always run.
//   W1_CPU_THROTTLE=6            slow every page's main thread by that factor (CDP), which
//                                reproduces the timing of a busy 2-vCPU CI runner.
//   W1_REPEAT=20                 repeat the project flow and the revocation soft-Back checks
//                                that many times in one server, to measure a flake's rate.
const repeat = Number(process.env.W1_REPEAT ?? 1);
const only = process.env.W1_ONLY
  ? new Set(process.env.W1_ONLY.split(","))
  : null;
const wants = (name) => !only || only.has(name);
const fixture = (name) => process.env.W1_FIXTURES === "1" && wants(name);
/** Applies W1_CPU_THROTTLE to every page the flows open, before their first navigation. */
function throttled(browser) {
  const rate = Number(process.env.W1_CPU_THROTTLE ?? 1);
  if (!(rate > 1)) return browser;
  const slow = async (page) =>
    (await page.context().newCDPSession(page)).send(
      "Emulation.setCPUThrottlingRate",
      { rate },
    );
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...args) => {
    const ctx = await newContext(...args);
    const newPage = ctx.newPage.bind(ctx);
    ctx.newPage = async () => {
      const page = await newPage();
      await slow(page);
      return page;
    };
    // Pages the site opens itself (popups) are slowed as they appear.
    ctx.on("page", (page) => void slow(page).catch(() => {}));
    return ctx;
  };
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...args) => {
    const page = await newPage(...args);
    await slow(page);
    return page;
  };
  return browser;
}
const api = createServer((req, res) => {
  requests.push({ url: req.url, headers: req.headers });
  if (serverHook?.(req, res)) return;
  // A throttled API names when to retry; the document's 429 must carry it (J23).
  const writeHead = res.writeHead.bind(res);
  res.writeHead = (code, headers) =>
    writeHead(
      code,
      code === 429 ? { ...headers, "Retry-After": "17" } : headers,
    );
  if (k5) {
    const send = (code, body) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/api/jobpostings/feed")
      return send(200, {
        jobPostings: [k5Job],
        pageInfo: { hasNextPage: false },
      });
    // Every post read applies public visibility (PublicPosts), so a revoked post leaves the
    // feed itself; only job lists keep returning revoked rows.
    if (req.url === "/api/posts/feed")
      return send(200, {
        posts: k5Public ? [k5Post] : [],
        pageInfo: { hasNextPage: false },
      });
    if (req.url === "/api/jobpostings/" + k5Job.id) return send(200, k5Job);
    if (req.url === "/api/posts/" + k5Post.id) return send(200, k5Post);
    if (
      req.url === `/api/jobPostings/${k5Job.id}/comments` ||
      req.url === `/api/posts/${k5Post.id}/comments`
    )
      return send(k5Public ? 200 : 403, []);
  }
  // Public profile document (C14) for the W5 browser flow; includes private fields the page must drop.
  const doc = profileDocs[req.url.replace("/api/profiles/", "")];
  if (req.url.startsWith("/api/profiles/") && doc) {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(doc));
  }
  if (overrides.has(req.url)) {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(overrides.get(req.url)));
  }
  if (malformed.has(req.url)) {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end("{not json");
  }
  // An unreachable visibility check: the connection drops without a response.
  if (dropped.has(req.url)) return req.socket.destroy();
  // Anonymous showcase feed (C01): read at request time with runtime settings.
  if (req.url === "/api/posts/feed") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        posts: [{ ...post, comments: 1 }],
        pageInfo: { hasNextPage: false },
      }),
    );
  }
  // Public job documents (C08/C09) for the W4 browser flow.
  if (
    req.url === "/api/jobpostings/" + id ||
    req.url === `/api/jobPostings/${id}/comments`
  ) {
    const questions = req.url.endsWith("/comments");
    res.writeHead(questions ? jobCommentStatus : 200, {
      "Content-Type": "application/json",
    });
    return res.end(JSON.stringify(questions ? [] : job));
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
    stdio: ["ignore", "pipe", "pipe"],
  },
);
// Keep the server log visible and searchable (rendering-mode failures are only logged).
let serverLog = "";
for (const stream of [next.stdout, next.stderr])
  stream.on("data", (chunk) => {
    serverLog += chunk;
    process.stderr.write(chunk);
  });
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
  browser = throttled(await chromium.launch());
  // J23: built without SERVER_API_URL, configured at start. Repeated requests render the
  // showcase from the runtime API every time and never log a static-to-dynamic failure.
  for (let i = 0; i < 3; i++)
    for (const route of ["/", "/home"]) {
      const r = await fetch(site + route);
      assert.equal(r.status, 200, route);
      assert.match(r.headers.get("cache-control") ?? "", /no-store/, route);
      if (route === "/")
        assert.match(
          await r.text(),
          /From the community[\s\S]*What finish brings out the grain in oak\?/,
          "the landing showcase must use the runtime API settings",
        );
    }
  assert.doesNotMatch(serverLog, /static to dynamic|DYNAMIC_SERVER_USAGE/i);
  // Robots policy: every route's X-Robots-Tag says exactly what its robots meta says.
  for (const route of [
    "/",
    "/home",
    "/jobs",
    "/AboutUs",
    "/privacy-policy",
    "/login",
    "/signup",
    "/verify-email",
    "/search/u?query=oak",
    "/search/p?query=oak",
    "/search/jobs?query=oak",
    "/posts/create",
    "/notifications",
    path,
    "/job/" + id,
    "/unknown",
  ]) {
    const r = await fetch(site + route);
    const html = await r.text();
    const metas = [
      ...html.matchAll(/<meta name="robots" content="([^"]+)"/g),
    ].map((m) => m[1]);
    // Crawlers combine every robots directive (Next adds a bare `noindex` to 404 documents).
    const directives = (values) =>
      [...new Set(values.flatMap((v) => v.split(/,\s*/)))].sort().join(", ");
    assert.ok(metas.length > 0, route);
    assert.equal(
      directives([r.headers.get("x-robots-tag") ?? ""]),
      directives(metas),
      route,
    );
    assert.match(r.headers.get("x-robots-tag"), /noindex/, route);
  }
  console.log(
    "PASS runtime-configured showcase across repeated renders, route-consistent noindex",
  );
  // The per-document read counts below start from here.
  requests = [];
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
    if (!wants("widths")) break;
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
  if (fixture("project"))
    for (let i = 0; i < repeat; i++)
      await (
        await import("./project-browser.mjs")
      ).projectFlow(browser, site, origin, id);
  if (fixture("account"))
    await (
      await import("./account-browser.mjs")
    ).accountFlow(browser, site, origin, id);
  if (fixture("posts"))
    await (
      await import("./posts-browser.mjs")
    ).postsFlow(browser, site, origin, id);
  if (fixture("jobs"))
    await (
      await import("./jobs-browser.mjs")
    ).jobsFlow(browser, site, origin, id);
  if (fixture("profiles"))
    await (
      await import("./profiles-browser.mjs")
    ).profilesFlow(browser, site, origin, id);
  if (fixture("notifications"))
    await (
      await import("./notifications-browser.mjs")
    ).notificationsFlow(browser, site, origin, id);
  if (fixture("parity"))
    await (
      await import("./parity-browser.mjs")
    ).parityFlow(browser, site, origin, id);
  if (fixture("continuity"))
    await (
      await import("./continuity-browser.mjs")
    ).continuityFlow(browser, site, origin, id);
  if (fixture("return-here"))
    await (
      await import("./return-here-browser.mjs")
    ).returnHereFlow(browser, site, origin, id);
  if (fixture("media"))
    await (
      await import("./media-browser.mjs")
    ).mediaFlow(browser, site, origin, overrides);
  if (fixture("feed")) {
    const flows = await import("./feed-continuity-browser.mjs");
    await flows.continuityFlow(browser, site, origin, id);
    await flows.discussionFlow(browser, site, origin, id);
    await flows.searchFlow(browser, site, origin, id);
  }
  if (fixture("fragments"))
    await (
      await import("./fragments-browser.mjs")
    ).fragmentsFlow(browser, site, origin, id);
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
  // J23: the status says what happened, at the response boundary. Denied is 403 (render),
  // throttled 429 with the API's Retry-After, unavailable 503 and unreadable 502 (src/proxy.ts).
  const expected = { 403: 403, 401: 403, 429: 429, 503: 503 };
  const withheld = async (doc, title, label) => {
    const res = await page.goto(site + doc);
    const html = await page.content();
    assert.ok(!html.includes(title), label + " leaked the title");
    assert.doesNotMatch(await page.title(), new RegExp(title.slice(0, 12)));
    assert.match(
      await page.locator("meta[name=robots]").first().getAttribute("content"),
      /noindex/,
      label,
    );
    const flightResponse = await fetch(site + doc, { headers: { RSC: "1" } });
    const flight = await flightResponse.text();
    assert.ok(!flight.includes(title), label + " leaked into Flight");
    // A throttled document says when to retry, in both the HTML and the Flight answer.
    for (const answer of [
      res.headers()["retry-after"],
      flightResponse.headers.get("retry-after"),
    ])
      assert.equal(answer ?? null, res.status() === 429 ? "17" : null, label);
    if ([429, 502, 503].includes(res.status())) {
      assert.equal(
        flightResponse.status,
        res.status(),
        label + " Flight status",
      );
      assert.match(res.headers()["cache-control"] ?? "", /no-store/, label);
      assert.match(res.headers()["x-robots-tag"] ?? "", /noindex/, label);
    }
    return res.status();
  };
  for (const [code, want] of Object.entries(expected)) {
    status = Number(code);
    assert.equal(await withheld(path, post.title, "post " + code), want);
  }
  status = 200;
  for (const [code, want] of Object.entries(expected)) {
    commentStatus = Number(code);
    assert.equal(
      await withheld(path, post.title, "post check " + code),
      want,
      "post visibility check " + code,
    );
  }
  commentStatus = undefined;
  malformed = new Set(["/api" + path + "/comments"]);
  assert.equal(await withheld(path, post.title, "malformed check"), 502);
  malformed = new Set();
  console.log("PASS missing, removed, denied, throttled and outage documents");
  // J31: a job is shown only after an affirmative visibility answer, on both job routes.
  for (const doc of ["/job/" + id, "/jobs/" + id]) {
    assert.equal((await page.goto(site + doc)).status(), 200);
    for (const [code, want] of Object.entries(expected)) {
      jobCommentStatus = Number(code);
      assert.equal(
        await withheld(doc, job.title, doc + " check " + code),
        want,
        doc + " visibility check " + code,
      );
    }
    jobCommentStatus = 200;
    malformed = new Set([`/api/jobPostings/${id}/comments`]);
    assert.equal(await withheld(doc, job.title, doc + " malformed"), 502);
    malformed = new Set();
    dropped = new Set([`/api/jobPostings/${id}/comments`]);
    assert.equal(await withheld(doc, job.title, doc + " offline"), 503);
    dropped = new Set();
    jobCommentStatus = 404;
    assert.equal(await withheld(doc, job.title, doc + " missing"), 404);
    jobCommentStatus = 200;
  }
  // History: a job that becomes restricted is not restored from the earlier visit.
  await ui.goto(site + "/job/" + id, { waitUntil: "load" });
  assert.equal(await ui.locator("h1").innerText(), job.title);
  await ui.goto(site + "/AboutUs", { waitUntil: "load" });
  jobCommentStatus = 403;
  await ui.goBack({ waitUntil: "load" });
  assert.equal(await ui.locator("h1").innerText(), "This page is restricted");
  assert.ok(!(await ui.content()).includes(job.title));
  jobCommentStatus = 200;
  console.log(
    "PASS job visibility: denied, throttled, malformed, offline and missing checks withhold HTML, Flight, metadata and Back",
  );
  if (wants("revocation")) {
    await revocationFlow();
    console.log(
      "PASS K5 revocation: soft Back (both job and post aliases), cold HTML/Flight, jobs feed, post feed Back, job search, discovery and showcase",
    );
  }
  if (wants("visibility"))
    await visibilityFlow({
      browser,
      site,
      origin,
      setServer: (hook) => (serverHook = hook),
    });
} finally {
  next.kill();
  api.close();
  api.closeAllConnections();
  await browser?.close();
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
 * In the page: records every DOM commit (a mutation batch) in which `text` is in the rendered
 * body, the document title or a meta tag, so a flash that a later snapshot misses still fails.
 * Inline Flight scripts of the original document are not rendered content and are skipped.
 */
function watchFor(text) {
  window.leaks = [];
  const shown = () => {
    const where = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode())
      if (
        !node.parentElement?.closest("script,style,template") &&
        node.data.includes(text)
      ) {
        where.push("body");
        break;
      }
    if (document.title.includes(text)) where.push("title");
    for (const meta of document.querySelectorAll("meta"))
      if (meta.content?.includes(text)) where.push("meta");
    return where;
  };
  new MutationObserver(() => {
    const where = shown();
    if (where.length)
      window.leaks.push(
        `${where.join("+")} at ${location.pathname}` +
          (document.getElementById("gone-title") ? " (thread denial)" : "") +
          (document.getElementById("proof-title") ? " (proof gate)" : ""),
      );
  }).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
}

// K5 (judge back.log): revocation reaches every place a job or post can still be on screen.
async function revocationFlow() {
  k5 = true;
  k5Public = true;
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  try {
    const browserCalls = [];
    await ctx.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin === site) return route.continue();
      if (url.origin !== origin) return route.abort();
      browserCalls.push(req.method() + " " + url.pathname);
      const reply = (json, status = 200) =>
        route.fulfill({
          status,
          json,
          headers: { "Access-Control-Allow-Origin": site },
        });
      if (url.pathname === "/api/jobpostings/feed")
        return reply({
          jobPostings: [k5Job],
          pageInfo: { hasNextPage: false },
        });
      if (url.pathname === "/api/posts/feed")
        return reply({
          posts: k5Public ? [k5Post] : [],
          pageInfo: { hasNextPage: false },
        });
      if (url.pathname === "/api/search/jobs") return reply([k5Job]);
      if (url.pathname === "/api/jobpostings/suggested")
        return reply([
          { jobPostingId: k5Job.id, title: k5Job.title, area: k5Job.area },
        ]);
      if (url.pathname === "/api/jobpostings/" + k5Job.id) return reply(k5Job);
      if (url.pathname === "/api/posts/" + k5Post.id) return reply(k5Post);
      if (
        url.pathname === `/api/jobPostings/${k5Job.id}/comments` ||
        url.pathname === `/api/posts/${k5Post.id}/comments`
      )
        return reply([], k5Public ? 200 : 403);
      if (/\/(suggested|similar|top-reputation)$/.test(url.pathname))
        return reply([]);
      return reply({}, 404);
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    // Soft Back to a detail document restored from the router cache, on every alias.
    const aliases = [
      ["/job/" + k5Job.id, k5Job.title],
      ["/jobs/" + k5Job.id, k5Job.title],
      ["/posts/" + k5Post.id, k5Post.title],
      ["/feed/" + k5Post.id, k5Post.title],
    ];
    for (const [doc, title] of Array(repeat).fill(aliases).flat()) {
      k5Public = true;
      await page.goto(site + doc + "?ref=mail#questions", {
        waitUntil: "load",
      });
      assert.equal(await page.locator("h1").first().innerText(), title, doc);
      assert.match(await page.title(), new RegExp(title.slice(0, 12)), doc);
      if (doc.includes("/job")) {
        // The side column's open work never lists the document's own job, so its title does not
        // travel in the streamed aside (a hidden pending-reveal container on a fast Back).
        await page.waitForLoadState("networkidle").catch(() => undefined);
        assert.equal(
          await page.locator(`aside a[href="/job/${k5Job.id}"]`).count(),
          0,
          doc + " aside lists the job itself",
        );
        const raw = await (await fetch(site + doc)).text();
        const asideStream = raw.slice(raw.indexOf("More on ExpertBridge"));
        assert.ok(
          !asideStream.includes(`href="/job/${k5Job.id}"`),
          doc + " streamed aside carries the job itself",
        );
      }
      await page.evaluate(() => (window.sameDocument = 1));
      await page.locator('header a[href="/AboutUs"]:visible').first().click();
      await page.waitForURL("**/AboutUs");
      k5Public = false;
      // Every committed DOM state from here on, not only the last one, is checked.
      await page.evaluate(watchFor, title);
      await page.goBack();
      // The denial is the gate's, replacing the whole document (never one inside it).
      await page
        .locator('section[aria-labelledby="proof-title"]')
        .getByText(/is restricted\./)
        .waitFor();
      assert.equal(
        await page.evaluate(() => window.sameDocument),
        1,
        doc + " soft",
      );
      assert.deepEqual(
        await page.evaluate(() => window.leaks),
        [],
        doc + " showed restored content before a fresh proof",
      );
      const html = await rendered(page);
      assert.ok(!html.includes(title), doc + " restored body or metadata");
      assert.doesNotMatch(
        await page.title(),
        new RegExp(title.slice(0, 12)),
        doc,
      );
      // Cold HTML and Flight agree: 403 without the document.
      const cold = await fetch(site + doc);
      assert.equal(cold.status, 403, doc);
      assert.ok(!(await cold.text()).includes(title), doc + " cold HTML");
      const flight = await fetch(site + doc, { headers: { RSC: "1" } });
      assert.ok(!(await flight.text()).includes(title), doc + " Flight");
      if (repeat > 1) console.log("ok K5 soft Back " + doc);
    }
    // Lists: a positive control first, then the same rows after revocation.
    const list = async (route, title, visible) => {
      await page.goto(site + route, { waitUntil: "load" });
      if (visible) await page.getByText(title).first().waitFor();
      else {
        await page.waitForFunction(
          () => !document.body.innerText.match(/Loading|Checking|Searching/),
        );
        assert.ok(!(await rendered(page)).includes(title), route + " revoked");
      }
    };
    for (const [route, title] of [
      ["/jobs", k5Job.title],
      ["/search/jobs?query=oak", k5Job.title],
      ["/home", k5Job.title], // Suggested jobs (discovery) and the Open work showcase
      ["/home", k5Post.title],
    ]) {
      k5Public = true;
      await list(route, title, true);
      k5Public = false;
      await list(route, title, false);
    }
    // Server showcase on the landing page and the community side column.
    for (const route of ["/", "/home"]) {
      k5Public = true;
      assert.match(
        await (await fetch(site + route)).text(),
        /Revocable walnut cabinet/,
        route,
      );
      k5Public = false;
      assert.doesNotMatch(
        await (await fetch(site + route)).text(),
        /Revocable walnut cabinet/,
        route,
      );
    }
    // Warm post feed restored on Back: rows are re-proven, not trusted from the cache.
    k5Public = true;
    await page.goto(site + "/home", { waitUntil: "load" });
    await page.getByRole("link", { name: k5Post.title }).first().waitFor();
    await page.locator('header a[href="/AboutUs"]:visible').first().click();
    await page.waitForURL("**/AboutUs");
    k5Public = false;
    await page.goBack();
    await page.getByRole("heading", { name: "Community" }).waitFor();
    await page.waitForFunction(
      () => !document.body.innerText.includes("Loading questions"),
    );
    assert.ok(
      !(await rendered(page)).includes(k5Post.title),
      "warm post feed on Back",
    );
    // Proofs are anonymous reads of the visibility-applying comment endpoints.
    assert.ok(
      browserCalls.some(
        (c) => c === `GET /api/jobPostings/${k5Job.id}/comments`,
      ),
    );
    assert.deepEqual(errors, []);
  } finally {
    k5 = false;
    k5Public = true;
    await ctx.close();
  }
}
