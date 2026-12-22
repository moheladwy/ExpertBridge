// J2/J3: the built composer's real picker through presign, bearer-free signed PUT, key
// attachment, reload, decoded image and advancing video for posts, jobs and both discussions.
// The storage fake enforces the signed values like S3 (a mismatch is a 403); tests/loopback
// proves those values against the API's own S3Service and a SigV4 check.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { audit } from "./a11y.mjs";

const storage = "https://storage.example.invalid";
const profile = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
// AwsS3__CacheControl / AwsS3__MaxFileSize, compiled into the fixture build (build-fixtures.mjs).
const cacheControl = "public,max-age=31536000";
const signedMaxSize = "157286400";
const signedHeaders =
  "cache-control;host;x-amz-meta-cache-control;x-amz-meta-file-extension;x-amz-meta-file-key;x-amz-meta-file-name;x-amz-meta-file-size;x-amz-meta-file-type;x-amz-meta-max-size";
const words =
  "Two oak units, each ninety centimetres wide, with finishing and installation.";
export async function mediaFlow(browser, site, origin, overrides) {
  // 8×8 opaque PNG.
  const png = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=red:s=8x8",
    "-frames:v",
    "1",
    "-c:v",
    "png",
    "-f",
    "image2pipe",
    "pipe:1",
  ]);
  const webm = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=160x90:r=15:d=1",
    "-c:v",
    "libvpx",
    "-threads",
    "1",
    "-f",
    "webm",
    "pipe:1",
  ]);
  let n = 0;
  const nextId = () =>
    "5b1d7a3e-0c2f-4e8a-9d61-" + String(++n).padStart(12, "0");
  const signed = new Map(); // key -> presign metadata
  const objects = new Map(); // key -> { type, body }
  const calls = [];
  const state = { failNextPut: false };
  const account = {
    localId: "media-user",
    email: "media@example.invalid",
    emailVerified: true,
    lastLoginAt: "1797800000000",
    createdAt: "1797800000000",
  };
  const author = { id: profile, firstName: "Amr", lastName: "Salem" };
  const docs = {}; // member reads by path
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  try {
    await ctx.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin === site) return route.continue();
      const cors = { "Access-Control-Allow-Origin": site };
      const reply = (json, status = 200) =>
        route.fulfill({ status, json, headers: cors });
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
      if (url.origin === storage) {
        const key = url.pathname.split("/").pop();
        if (req.method() === "GET") {
          const object = objects.get(key);
          return object
            ? route.fulfill({
                status: 200,
                body: object.body,
                headers: { ...cors, "Content-Type": object.type },
              })
            : route.fulfill({ status: 404, headers: cors });
        }
        const grant = signed.get(key);
        const h = req.headers();
        calls.push({ method: "PUT", path: url.pathname, headers: h });
        const expected = grant && {
          "cache-control": cacheControl,
          "x-amz-meta-cache-control": cacheControl,
          "x-amz-meta-max-size": signedMaxSize,
          "x-amz-meta-file-key": key,
          "x-amz-meta-file-name": grant.name,
          "x-amz-meta-file-size": String(grant.size),
          "x-amz-meta-file-type": grant.type,
          "x-amz-meta-file-extension": grant.extension,
        };
        if (
          !grant ||
          h.authorization ||
          h.cookie ||
          Object.entries(expected).some(([k, v]) => h[k] !== v)
        )
          return route.fulfill({
            status: 403,
            body: "SignatureDoesNotMatch",
            headers: cors,
          });
        if (state.failNextPut) {
          state.failNextPut = false;
          return route.fulfill({
            status: 403,
            body: "Request has expired",
            headers: cors,
          });
        }
        objects.set(key, {
          type: h["content-type"],
          body: req.postDataBuffer(),
        });
        return route.fulfill({ status: 200, headers: cors });
      }
      if (url.origin !== origin) return route.abort();
      if (/\/(suggested|similar|top-reputation)$/.test(url.pathname))
        return reply({}, 404);
      const auth = req.headers().authorization ?? null;
      const body = req.postDataJSON?.() ?? null;
      calls.push({ method: req.method(), path: url.pathname, auth, body });
      if (auth !== "Bearer synthetic-local-session") return reply({}, 401);
      if (url.pathname === "/api/profiles")
        return reply({
          id: profile,
          email: account.email,
          isOnboarded: true,
          isBanned: false,
        });
      if (url.pathname === "/api/media/generate-urls") {
        assert.equal(body.files.length, 1);
        const key = nextId();
        signed.set(key, body.files[0]);
        return reply([
          {
            key,
            url: `${storage}/eb413-media/${key}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-SignedHeaders=${encodeURIComponent(signedHeaders)}&X-Amz-Signature=fixture`,
          },
        ]);
      }
      const medias = (list) =>
        (list ?? []).map((m) => ({
          url: `${storage}/eb413-media/${m.key}`,
          type: m.type,
          name: "",
        }));
      if (req.method() === "POST" && url.pathname === "/api/posts") {
        const id = nextId();
        const row = {
          id,
          ...body,
          author,
          upvotes: 0,
          downvotes: 0,
          comments: 0,
          medias: medias(body.media),
        };
        docs[`/api/posts/${id}`] = row;
        docs[`/api/posts/${id}/comments`] = [];
        overrides.set(`/api/posts/${id}`, row);
        overrides.set(`/api/posts/${id}/comments`, []);
        return reply(row, 201);
      }
      if (req.method() === "POST" && url.pathname === "/api/jobpostings") {
        const id = nextId();
        const row = {
          id,
          ...body,
          author,
          upvotes: 0,
          downvotes: 0,
          comments: 0,
          medias: medias(body.media),
        };
        docs[`/api/jobpostings/${id}`] = row;
        docs[`/api/jobPostings/${id}/comments`] = [];
        overrides.set(`/api/jobpostings/${id}`, row);
        overrides.set(`/api/jobPostings/${id}/comments`, []);
        return reply(row, 201);
      }
      if (req.method() === "POST" && url.pathname === "/api/comments") {
        const list = body.postId
          ? `/api/posts/${body.postId}/comments`
          : `/api/jobPostings/${body.jobPostingId}/comments`;
        const row = {
          id: nextId(),
          ...body,
          author,
          authorId: profile,
          upvotes: 0,
          downvotes: 0,
          replies: [],
          medias: medias(body.media),
        };
        docs[list] = [...(docs[list] ?? []), row];
        overrides.set(list, docs[list]);
        return reply(row, 201);
      }
      if (req.method() === "GET" && docs[url.pathname])
        return reply(docs[url.pathname]);
      return reply({}, 404);
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const attach = async (files, ready) => {
      await page.locator("input[type=file]").first().setInputFiles(files);
      await page.getByText(ready).waitFor();
    };
    const image = { name: "shelf.png", mimeType: "image/png", buffer: png };
    const video = { name: "motion.webm", mimeType: "video/webm", buffer: webm };
    // Decoded image and advancing video in the rendered gallery, from storage readback.
    const plays = async () => {
      const gallery = page.locator(".eb-media").first();
      await gallery.scrollIntoViewIfNeeded();
      await page.waitForFunction(() =>
        [...document.querySelectorAll(".eb-media img")].some(
          (i) => i.complete && i.naturalWidth === 8,
        ),
      );
      const time = await page.evaluate(async () => {
        const v = document.querySelector(".eb-media video");
        if (!v) return -1;
        v.muted = true;
        await v.play();
        await new Promise((resolve, reject) => {
          const stop = setTimeout(() => reject(Error("Video stalled")), 5000);
          v.ontimeupdate = () => {
            if (v.currentTime > 0) {
              clearTimeout(stop);
              resolve();
            }
          };
        });
        v.pause();
        return v.currentTime;
      });
      return time;
    };
    const created = (path) =>
      calls.filter((c) => c.method === "POST" && c.path === path).pop();
    // #413 J2: a discussion attachment (image and video) is stored, attached, and after a reload
    // decodes and plays from storage inside the comment, for both discussions.
    const discussionPlays = async (label, body) => {
      assert.deepEqual(
        body.media.map((m) => m.type),
        ["image/png", "video/webm"],
        label,
      );
      for (const m of body.media) assert.ok(objects.has(m.key), label);
      await page.reload();
      const gallery = page.locator('article[id^="comment-"] .eb-media').first();
      await gallery.waitFor();
      await gallery.scrollIntoViewIfNeeded();
      const [width, time] = await gallery.evaluate(async (el) => {
        const img = el.querySelector("img"),
          v = el.querySelector("video");
        await img.decode();
        v.muted = true;
        await v.play();
        await new Promise((resolve, reject) => {
          const stop = setTimeout(() => reject(Error("Video stalled")), 5000);
          v.ontimeupdate = () => {
            if (v.currentTime > 0) {
              clearTimeout(stop);
              resolve();
            }
          };
        });
        v.pause();
        return [img.naturalWidth, v.currentTime];
      });
      assert.equal(width, 8, label + " image decode");
      assert.ok(time > 0, label + " video playback");
    };
    const puts = () =>
      calls.filter(
        (c) => c.method === "PUT" && c.path.startsWith("/eb413-media/"),
      );

    // Post: sign in, attach image + video, an expired upload blocks publishing until retried.
    await page.goto(site + "/posts/create");
    await page.waitForURL(/\/login\?returnTo=/);
    await page.getByLabel("Email address").fill(account.email);
    await page.getByLabel("Password").fill("local-only");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(site + "/posts/create");
    await page
      .getByLabel("Question title")
      .fill("How should I finish oak shelves?");
    await page.getByLabel("Details").fill(words);
    state.failNextPut = true;
    await attach([image, video], /1 of 2 attachments ready/);
    await page.getByText("Upload failed").waitFor();
    await page.getByRole("button", { name: "Publish question" }).click();
    await page
      .getByText("1 attachment failed to upload. Retry or remove it first.")
      .first()
      .waitFor();
    assert.equal(created("/api/posts"), undefined, "never a subset");
    await page.getByRole("button", { name: /^Retry / }).click();
    await page.getByText("2 of 2 attachments ready").waitFor();
    await audit(page);
    await page.getByRole("button", { name: "Publish question" }).click();
    await page.waitForURL(/\/posts\/5b1d7a3e-/);
    const postId = page.url().split("/").pop();
    const post = created("/api/posts");
    assert.deepEqual(
      post.body.media.map((m) => m.type),
      ["image/png", "video/webm"],
    );
    for (const m of post.body.media) assert.ok(objects.has(m.key), m.key);
    // Image, video and the retried upload after the expired one: three signed PUTs, no bearer.
    assert.equal(puts().length, 3);
    for (const put of puts()) {
      assert.equal(put.headers.authorization, undefined);
      assert.equal(put.headers["cache-control"], cacheControl);
    }
    await page.reload();
    assert.ok((await plays()) > 0);
    console.log(
      "PASS post media: picker, presign, signed PUT, expiry retry, no subset, key attach, reload, decode and playback",
    );

    // Post discussion: an attached reply renders and decodes after the refresh.
    await page.getByLabel("Your reply").fill("Here is the finish on a sample.");
    await attach([image, video], "2 of 2 attachments ready");
    await page.getByRole("button", { name: "Post reply" }).click();
    await page.getByText("Here is the finish on a sample.").waitFor();
    const reply = created("/api/comments");
    assert.equal(reply.body.postId, postId);
    await discussionPlays("post reply", reply.body);
    await page
      .getByRole("link", { name: /^Open image 1 of 2$/ })
      .first()
      .waitFor();
    console.log(
      "PASS post reply media through the same signed upload: reload, decode and playback",
    );

    // Job posting and its question thread.
    await page.goto(site + "/job-postings/create");
    await page.getByLabel("Job title").fill("Build oak wall shelves");
    await page.getByLabel("Budget (USD)").fill("900");
    await page.getByLabel("Location").fill("Maadi, Cairo");
    await page.getByLabel("Project description").fill(words);
    await attach([image, video], "2 of 2 attachments ready");
    await page.getByRole("button", { name: "Publish job" }).click();
    await page.waitForURL(/\/job\/5b1d7a3e-/);
    const job = created("/api/jobpostings");
    assert.deepEqual(
      job.body.media.map((m) => m.type),
      ["image/png", "video/webm"],
    );
    await page.reload();
    assert.ok((await plays()) > 0);
    await page.getByLabel("Add a comment").fill("Is the wall concrete?");
    await attach([image, video], "2 of 2 attachments ready");
    await page.getByRole("button", { name: "Send comment" }).click();
    await page.getByText("Is the wall concrete?").waitFor();
    const question = created("/api/comments");
    assert.equal(question.body.jobPostingId, page.url().split("/").pop());
    await discussionPlays("job question", question.body);
    assert.deepEqual(errors, []);
    console.log(
      "PASS job and job-question media: signed upload, key attach, reload, decode and playback",
    );
  } finally {
    await ctx.close();
  }
}
