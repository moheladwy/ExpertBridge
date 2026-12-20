import test from "node:test";
import assert from "node:assert/strict";
import { SessionOwner } from "../src/browser/session";
import { upload } from "../src/browser/storage";
const api = "https://api.example.invalid",
  storage = "https://storage.example.invalid";
const key = "1c16c943-c82b-4651-9e00-865ab46cc4dd";
const file = new File(["test"], "sample.PNG", { type: "image/png" });
const cacheControl = "private, no-store";
const expected = {
  "cache-control": cacheControl,
  "x-amz-meta-file-name": file.name,
  "x-amz-meta-file-size": String(file.size),
  "x-amz-meta-file-key": key,
  "x-amz-meta-file-extension": ".png",
  "x-amz-meta-file-type": "image",
  "x-amz-meta-cache-control": cacheControl,
  "x-amz-meta-max-size": "104857600",
};
const signed = ["host", ...Object.keys(expected)].sort().join(";");
function probe(
  calls: Request[],
  names: string,
  settings: { cacheControl?: string; maxFileSize?: number },
  input = file,
) {
  const s = new SessionOwner().begin({
    uid: "test",
    email: "test@example.invalid",
    emailVerified: true,
    getIdToken: async () => "test",
  });
  return upload(
    s,
    { api, storage, ...settings },
    input,
    new AbortController().signal,
    async (req) => {
      calls.push(req);
      return req.method === "POST"
        ? Response.json([
            {
              key,
              url:
                storage +
                "/eb413-media/" +
                key +
                "?X-Amz-SignedHeaders=" +
                encodeURIComponent(names),
            },
          ])
        : new Response(null, { status: 200 });
    },
  );
}
test("non-ASCII file names have matching header-safe wire metadata without renaming the local file", async () => {
  const calls: Request[] = [];
  const input = new File(["test"], "رفوف.png", { type: "image/png" });
  await probe(calls, signed, { cacheControl, maxFileSize: 104857600 }, input);
  const name = (await calls[0].json()).files[0].name;
  assert.equal(name, encodeURIComponent(input.name));
  assert.equal(calls[1].headers.get("x-amz-meta-file-name"), name);
  assert.equal(input.name, "رفوف.png");
});
test("reject control characters or stricter deployment limits before granting", async () => {
  for (const [name, limit] of [
    ["bad\r\nname.png", 100],
    ["image.png", 3],
    ["image.png", NaN],
  ] as const) {
    const calls: Request[] = [];
    await assert.rejects(
      probe(
        calls,
        signed,
        { cacheControl, maxFileSize: limit },
        new File(["test"], name, { type: "image/png" }),
      ),
    );
    assert.equal(calls.length, 0);
  }
});
test("direct PUT mirrors the presigner metadata and deployment policy", async () => {
  const calls: Request[] = [];
  assert.equal(
    await probe(calls, signed, { cacheControl, maxFileSize: 104857600 }),
    key,
  );
  for (const [name, value] of Object.entries(expected))
    assert.equal(calls[1].headers.get(name), value, name);
  assert.equal(calls[1].headers.has("Authorization"), false);
  assert.equal(calls[1].credentials, "omit");
});
test("fail closed before a PUT requiring unconfigured or unsupported signed headers", async () => {
  for (const [names, config] of [
    [signed, { cacheControl }],
    [signed, { maxFileSize: 104857600 }],
    [signed + ";authorization", { cacheControl, maxFileSize: 104857600 }],
  ] as const) {
    const calls: Request[] = [];
    await assert.rejects(probe(calls, names, config));
    assert.equal(calls.length, 1);
  }
});
