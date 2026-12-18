import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { SessionOwner } from "../src/browser/session";
const file = new File(["image sample"], "oak.png", { type: "image/png" });
const key = "1c16c943-c82b-4651-9e00-865ab46cc4dd";
const api = "https://api.example.invalid",
  storage = "https://storage.example.invalid";
const user = {
  uid: "one",
  email: "one@example.invalid",
  emailVerified: true,
  getIdToken: async () => "synthetic",
};
test("presign is authenticated but the direct storage write carries no bearer or cookies", async () => {
  assert.ok(
    existsSync("src/browser/storage.ts"),
    "storage transport not implemented",
  );
  const { upload } = await import("../src/browser/storage");
  const calls: Request[] = [];
  const result = await upload(
    new SessionOwner().begin(user),
    { api, storage },
    file,
    new AbortController().signal,
    async (req) => {
      calls.push(req);
      return calls.length === 1
        ? Response.json([
            { key, url: storage + "/" + key + "?signature=temporary" },
          ])
        : new Response(null, { status: 200 });
    },
  );
  assert.equal(result, key);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["POST", "PUT"],
  );
  assert.equal(calls[0].url, api + "/api/media/generate-urls");
  assert.equal(calls[0].headers.get("authorization"), "Bearer synthetic");
  assert.deepEqual(await calls[0].json(), {
    files: [
      {
        contentType: file.type,
        type: "image",
        name: file.name,
        size: file.size,
        extension: ".png",
      },
    ],
  });
  const put = calls[1];
  assert.equal(put.credentials, "omit");
  assert.equal(put.redirect, "error");
  assert.equal(put.headers.get("authorization"), null);
  assert.equal(await put.text(), "image sample");
});
test("reject unexpected upload destinations, key mismatch, cancellation or sign-out before any PUT", async () => {
  const { upload } = await import("../src/browser/storage");
  for (const mode of ["mismatch", "foreign", "signout", "cancel"]) {
    const owner = new SessionOwner();
    const ac = new AbortController();
    let calls = 0;
    await assert.rejects(
      upload(owner.begin(user), { api, storage }, file, ac.signal, async () => {
        calls++;
        if (mode === "signout") owner.clear();
        if (mode === "cancel") ac.abort();
        return Response.json([
          {
            key,
            url:
              (mode === "foreign" ? api : storage) +
              "/" +
              (mode === "mismatch" ? "abc" : key),
          },
        ]);
      }),
    );
    assert.equal(calls, 1);
  }
});
