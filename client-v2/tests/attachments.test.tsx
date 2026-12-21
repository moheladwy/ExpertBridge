import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import React from "react";
import { JSDOM } from "jsdom";
import { SessionOwner } from "../src/browser/session";
import { ApiFailure } from "../src/browser/api";
import type { UploadPhase } from "../src/browser/storage";
import type { AttachmentRow } from "../src/features/attachments-batch";

const { window } = new JSDOM(
  "<!doctype html><html lang='en'><body></body></html>",
  { url: "http://localhost/" },
);
Object.assign(globalThis, { window, document: window.document });

// Production API settings (AwsS3__CacheControl, AwsS3__MaxFileSize), compiled into the build.
const storage = "https://storage.example.invalid";
Object.assign(process.env, {
  NEXT_PUBLIC_MEDIA_ORIGIN: storage,
  NEXT_PUBLIC_MEDIA_CACHE_CONTROL: "public,max-age=31536000",
  NEXT_PUBLIC_MEDIA_MAX_SIZE: "157286400",
});
// What AWSSDK.S3 signs for S3Service.GetPresignedPutUrlAsync.
const signed =
  "cache-control;host;x-amz-meta-cache-control;x-amz-meta-file-extension;x-amz-meta-file-key;x-amz-meta-file-name;x-amz-meta-file-size;x-amz-meta-file-type;x-amz-meta-max-size";
const keys = [1, 2, 3, 4, 5, 6, 7, 8, 9, "a", "b", "c"].map(
  (n) => "1c16c943-c82b-4651-9e00-865ab46cc4d" + n,
);
const png = (name = "oak.png") =>
  new File(["image sample"], name, { type: "image/png" });

async function testing() {
  const [{ cleanup, fireEvent, render, screen, waitFor }] = await Promise.all([
    import("@testing-library/react"),
  ]);
  return { cleanup, fireEvent, render, screen, waitFor };
}
afterEach(async () => (await testing()).cleanup());

/** A controllable uploader: every call waits until the test settles it. */
function controlled() {
  const calls: {
    file: File;
    signal: AbortSignal;
    phase: (p: UploadPhase) => void;
    resolve: (key: string) => void;
    reject: (e: Error) => void;
  }[] = [];
  const uploader = (
    file: File,
    signal: AbortSignal,
    phase: (p: UploadPhase) => void,
  ) =>
    new Promise<string>((resolve, reject) =>
      calls.push({ file, signal, phase, resolve, reject }),
    );
  return { calls, uploader };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("the shipped picker uploads with the exact deployed signed values and attaches the key", async () => {
  const { render, screen, fireEvent, waitFor } = await testing();
  const requests: Request[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Request) => {
    requests.push(input);
    return input.method === "POST"
      ? Response.json([
          {
            key: keys[0],
            url: `${storage}/eb413-media/${keys[0]}?X-Amz-SignedHeaders=${encodeURIComponent(signed)}`,
          },
        ])
      : new Response(null, { status: 200 });
  }) as typeof fetch;
  try {
    const { useAttachments } = await import("../src/features/attachments");
    const session = new SessionOwner().begin({
      uid: "one",
      email: "one@example.invalid",
      emailVerified: true,
      getIdToken: async () => "synthetic",
    });
    let media: () => { key: string; type: string }[] = () => [];
    function Composer() {
      const files = useAttachments({
        session,
        origin: "https://api.example.invalid",
      });
      media = files.media;
      return <form>{files.ui}</form>;
    }
    const { container } = render(<Composer />);
    const input = container.querySelector("input[type=file]");
    assert.ok(input, "the picker must be present in a configured build");
    fireEvent.change(input, { target: { files: [png()] } });
    // Settled either way: ready, or failed before or after the storage PUT.
    await waitFor(() =>
      assert.ok(
        screen.queryByText(/Ready|Upload failed/) && !screen.queryByText(/…/),
      ),
    );
    assert.deepEqual(
      requests.map((r) => r.method),
      ["POST", "PUT"],
      "the signed PUT must be sent",
    );
    screen.getByText("1 of 1 attachments ready");
    const put = requests[1];
    assert.equal(put.headers.get("cache-control"), "public,max-age=31536000");
    assert.equal(
      put.headers.get("x-amz-meta-cache-control"),
      "public,max-age=31536000",
    );
    assert.equal(put.headers.get("x-amz-meta-max-size"), "157286400");
    assert.equal(put.headers.get("authorization"), null);
    assert.deepEqual(media(), [{ key: keys[0], type: "image/png" }]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("an unconfigured build says attachments are unavailable instead of hiding the picker", async () => {
  const { render, screen } = await testing();
  const saved = process.env.NEXT_PUBLIC_MEDIA_MAX_SIZE;
  delete process.env.NEXT_PUBLIC_MEDIA_MAX_SIZE;
  try {
    const { useAttachments } = await import("../src/features/attachments");
    function Composer() {
      const files = useAttachments({
        session: new SessionOwner().begin({
          uid: "one",
          email: "one@example.invalid",
          emailVerified: true,
          getIdToken: async () => "synthetic",
        }),
        origin: "https://api.example.invalid",
      });
      return <form>{files.ui}</form>;
    }
    render(<Composer />);
    screen.getByText(/media storage is not configured/);
  } finally {
    process.env.NEXT_PUBLIC_MEDIA_MAX_SIZE = saved;
  }
});

test("a selection is reserved as a whole: overlapping picks never exceed ten or add a subset", async () => {
  const { AttachmentBatch } = await import("../src/features/attachments-batch");
  const { calls, uploader } = controlled();
  const seen: AttachmentRow[][] = [];
  const batch = new AttachmentBatch(uploader, 100 * 1024 * 1024, (rows) =>
    seen.push(rows),
  );
  // Two picks before any upload settles: 6 + 6 would exceed the API's ten.
  assert.equal(
    batch.add([1, 2, 3, 4, 5, 6].map((n) => png(`a${n}.png`))),
    null,
  );
  const refused = batch.add([1, 2, 3, 4, 5, 6].map((n) => png(`b${n}.png`)));
  assert.match(refused ?? "", /4 more files.*Nothing was added/);
  assert.equal(batch.rows().length, 6);
  assert.equal(calls.length, 6);
  // One invalid file refuses the whole selection.
  const mixed = batch.add([
    png("c1.png"),
    new File(["x"], "notes.txt", { type: "text/plain" }),
  ]);
  assert.match(mixed ?? "", /Nothing was added\. notes\.txt/);
  assert.equal(batch.rows().length, 6);
  assert.equal(calls.length, 6);
  assert.ok(seen.length > 0);
});

test("progress, removal with cancellation, expiry, retry and partial failure never submit a subset", async () => {
  const { AttachmentBatch } = await import("../src/features/attachments-batch");
  const { calls, uploader } = controlled();
  const states: string[][] = [];
  const batch = new AttachmentBatch(uploader, 100 * 1024 * 1024, (rows) =>
    states.push(rows.map((r) => r.state)),
  );
  batch.add([png("one.png"), png("two.png"), png("three.png")]);
  assert.equal(batch.blocked(), "Wait for attachments to finish uploading.");
  assert.throws(() => batch.media());
  // Progress: preparing → sending → ready, reported per row.
  calls[0].phase("sending");
  assert.deepEqual(states.at(-1), ["sending", "preparing", "preparing"]);
  calls[0].resolve(keys[0]);
  await tick();
  assert.deepEqual(states.at(-1), ["ready", "preparing", "preparing"]);
  // Removing an in-flight row cancels its request; its late success is ignored.
  const [, second] = batch.rows();
  batch.remove(second.id);
  assert.equal(calls[1].signal.aborted, true);
  calls[1].resolve(keys[1]);
  await tick();
  assert.deepEqual(
    batch.rows().map((r) => r.name),
    ["one.png", "three.png"],
  );
  // An expired presigned URL (storage 403) fails the row; nothing can be submitted.
  calls[2].reject(Error("Storage did not confirm the upload"));
  await tick();
  assert.match(batch.blocked() ?? "", /1 attachment failed to upload/);
  assert.throws(() => batch.media(), /failed to upload/);
  // Retry presigns again and completes the batch, in the original order.
  batch.retry(batch.rows()[1].id);
  assert.equal(calls.length, 4);
  assert.equal(calls[3].file.name, "three.png");
  calls[3].resolve(keys[3]);
  await tick();
  assert.equal(batch.blocked(), null);
  assert.deepEqual(batch.media(), [
    { key: keys[0], type: "image/png" },
    { key: keys[3], type: "image/png" },
  ]);
});

test("a closed batch ignores completions and JPEG aliases are canonical", async () => {
  const { AttachmentBatch } = await import("../src/features/attachments-batch");
  const { calls, uploader } = controlled();
  let emitted = 0;
  const batch = new AttachmentBatch(uploader, 100 * 1024 * 1024, () => {
    emitted++;
  });
  batch.add([new File(["x"], "photo.JPG", { type: "image/jpg" })]);
  assert.equal(batch.rows()[0].type, "image/jpeg");
  batch.close();
  const after = emitted;
  assert.equal(calls[0].signal.aborted, true);
  calls[0].resolve(keys[0]);
  await tick();
  assert.equal(emitted, after);
  assert.deepEqual(batch.rows(), []);
});

test("create requests refuse an oversized or invalid media list instead of truncating it", async () => {
  const { addComment } = await import("../src/browser/comments");
  const session = new SessionOwner().begin({
    uid: "one",
    email: "one@example.invalid",
    emailVerified: true,
    getIdToken: async () => "synthetic",
  });
  let sent = 0;
  const eleven = keys.slice(0, 11).map((key) => ({ key, type: "image/png" }));
  await assert.rejects(
    addComment(
      session,
      "https://api.example.invalid",
      { kind: "post", id: keys[0] },
      "A useful answer with an attachment.",
      null,
      async () => {
        sent++;
        return Response.json({});
      },
      eleven,
    ),
    (e) => e instanceof ApiFailure && e.kind === "invalid",
  );
  assert.equal(sent, 0);
});

test("every attachment is shown with its own open link, including item five and beyond", async () => {
  const { render, screen } = await testing();
  const { MediaGallery } = await import("../src/features/posts/post-card");
  const media = keys.slice(0, 6).map((key, i) => ({
    url: `${storage}/${key}`,
    type: i === 5 ? "video/webm" : "image/png",
    name: "",
  }));
  render(<MediaGallery media={media} />);
  const links = screen.getAllByRole("link", { name: /^Open (image|video)/ });
  assert.equal(links.length, 6);
  assert.equal(links[5].getAttribute("href"), media[5].url);
  assert.equal(links[5].textContent, "Open video 6 of 6");
});
