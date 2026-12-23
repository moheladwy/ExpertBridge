import test from "node:test";
import assert from "node:assert/strict";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { SessionOwner } from "../src/browser/session";
import { upload, type UploadTarget } from "../src/browser/storage";
import { mediaPolicy, releaseProblems } from "../src/contracts/media";
const api = "https://api.example.invalid",
  storage = "https://storage.example.invalid";
const key = "1c16c943-c82b-4651-9e00-865ab46cc4dd";
const file = new File(["test"], "sample.PNG", { type: "image/png" });
// Production API settings (AwsS3__CacheControl, AwsS3__MaxFileSize); the legacy client
// hard-coded the same two values in client/src/features/media/mediaSlice.ts.
const deployed = {
  origin: storage,
  cacheControl: "public,max-age=31536000",
  maxSize: "157286400",
};
test("cache-control accepts only 1–256 printable ASCII bytes with no surrounding space", () => {
  for (const [cacheControl, expected] of [
    ["", false],
    ["!", true],
    ["~", true],
    ["a" + " ".repeat(254) + "b", true],
    ["a" + " ".repeat(255) + "b", false],
    [" a", false],
    ["a ", false],
    ["a\tb", false],
    ["a\n", false],
    ["a\u007fb", false],
    ["café", false],
  ] as const)
    assert.equal(
      mediaPolicy({ ...deployed, cacheControl }).ok,
      expected,
      JSON.stringify(cacheControl),
    );
});
// X-Amz-SignedHeaders that AWSSDK.S3 4.0.24.1 emits for S3Service.GetPresignedPutUrlAsync
// (server/ExpertBridge.Application/Services/S3Service.cs): Cache-Control plus seven metadata
// headers. tests/loopback reproduces it with the server's own S3Service and verifies SigV4.
const signed =
  "cache-control;host;x-amz-meta-cache-control;x-amz-meta-file-extension;x-amz-meta-file-key;x-amz-meta-file-name;x-amz-meta-file-size;x-amz-meta-file-type;x-amz-meta-max-size";
const expected = {
  "cache-control": "public,max-age=31536000",
  "x-amz-meta-file-name": file.name,
  "x-amz-meta-file-size": String(file.size),
  "x-amz-meta-file-key": key,
  "x-amz-meta-file-extension": ".png",
  "x-amz-meta-file-type": "image",
  "x-amz-meta-cache-control": "public,max-age=31536000",
  "x-amz-meta-max-size": "157286400",
};
// Exactly what src/features/attachments.tsx passes to upload() for these build settings.
function shipped() {
  const result = mediaPolicy(deployed);
  assert.ok(result.ok);
  const { cacheControl, signedMaxSize, maxFileSize } = result.policy;
  return { cacheControl, signedMaxSize, maxFileSize };
}
function probe(
  calls: Request[],
  names: string,
  settings: Omit<UploadTarget, "api" | "storage">,
  input = file,
  returned?: Record<string, unknown>,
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
              ...(returned ? { headers: returned } : {}),
            },
          ])
        : new Response(null, { status: 200 });
    },
  );
}
test("the shipped media policy sends the exact deployed signed values on a bearer-free PUT", async () => {
  const calls: Request[] = [];
  assert.equal(await probe(calls, signed, shipped()), key);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["POST", "PUT"],
  );
  for (const [name, value] of Object.entries(expected))
    assert.equal(calls[1].headers.get(name), value, name);
  assert.equal(calls[1].headers.get("content-type"), "image/png");
  assert.equal(calls[1].headers.has("Authorization"), false);
  assert.equal(calls[1].credentials, "omit");
  assert.equal(calls[1].redirect, "error");
});
test("the signed max-size is the signer's value, never the local upload limit", () => {
  const result = mediaPolicy(deployed);
  assert.ok(result.ok);
  assert.equal(result.policy.signedMaxSize, "157286400");
  // MediaUploadPolicy (#477): the presign validator and the signer share one 150 MiB limit.
  assert.equal(result.policy.maxFileSize, 150 * 1024 * 1024);
  const smaller = mediaPolicy({ ...deployed, maxSize: "1048576" });
  assert.ok(smaller.ok);
  assert.equal(smaller.policy.maxFileSize, 1048576);
});
test("files over the local limit are refused before presign, whatever the signer allows", async () => {
  const calls: Request[] = [];
  const big = {
    name: "big.mp4",
    type: "video/mp4",
    size: 150 * 1024 * 1024 + 1,
  } as File;
  await assert.rejects(probe(calls, signed, shipped(), big));
  assert.equal(calls.length, 0);
});
test("signed values the API returns are echoed verbatim, whatever this build was configured with (#477)", async () => {
  const calls: Request[] = [];
  const returned = {
    ...Object.fromEntries(
      Object.entries(expected).map(([k, v]) => [
        k === "cache-control" ? "Cache-Control" : k,
        v,
      ]),
    ),
    "Cache-Control": "public,max-age=600",
    "x-amz-meta-cache-control": "public,max-age=600",
    "x-amz-meta-max-size": "209715200",
  };
  // No signed settings at all: the response alone is enough.
  assert.equal(
    await probe(calls, signed, { maxFileSize: 1024 }, file, returned),
    key,
  );
  assert.equal(calls[1].headers.get("cache-control"), "public,max-age=600");
  assert.equal(
    calls[1].headers.get("x-amz-meta-cache-control"),
    "public,max-age=600",
  );
  assert.equal(calls[1].headers.get("x-amz-meta-max-size"), "209715200");
  assert.equal(calls[1].headers.get("x-amz-meta-file-key"), key);
});
test("a long international file name is echoed from the response (#477)", async () => {
  const calls: Request[] = [];
  const input = new File(["test"], "ر".repeat(90) + ".png", {
    type: "image/png",
  });
  const name = encodeURIComponent(input.name);
  assert.ok(name.length > 256);
  const returned = {
    ...Object.fromEntries(
      Object.entries(expected).map(([k, v]) => [
        k === "cache-control" ? "Cache-Control" : k,
        v,
      ]),
    ),
    "x-amz-meta-file-name": name,
  };
  assert.equal(await probe(calls, signed, {}, input, returned), key);
  assert.equal(calls[1].headers.get("x-amz-meta-file-name"), name);
});
test("a partial returned map never mixes in build settings", async () => {
  const calls: Request[] = [];
  const partial = { "x-amz-meta-max-size": "157286400" };
  await assert.rejects(probe(calls, signed, shipped(), file, partial));
  assert.equal(calls.length, 1);
});
test("an unsafe or missing returned header value fails closed before the PUT", async () => {
  for (const returned of [
    { "Cache-Control": "public\r\nx: y", "x-amz-meta-max-size": "1" },
    { "Cache-Control": "a".repeat(2049), "x-amz-meta-max-size": "1" },
    { "Cache-Control": 5, "x-amz-meta-max-size": "1" },
  ]) {
    const calls: Request[] = [];
    await assert.rejects(probe(calls, signed, {}, file, returned));
    assert.equal(calls.length, 1, JSON.stringify(returned));
  }
});
test("image/jpg is sent as image/jpeg, which both API validators accept", async () => {
  const calls: Request[] = [];
  const photo = new File(["test"], "photo.JPG", { type: "image/jpg" });
  await probe(calls, signed, shipped(), photo);
  const sent = (await calls[0].json()).files[0];
  assert.equal(sent.contentType, "image/jpeg");
  assert.equal(sent.type, "image");
  assert.equal(calls[1].headers.get("content-type"), "image/jpeg");
});
test("non-ASCII file names have matching header-safe wire metadata without renaming the local file", async () => {
  const calls: Request[] = [];
  const input = new File(["test"], "رفوف.png", { type: "image/png" });
  await probe(calls, signed, shipped(), input);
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
        { ...shipped(), maxFileSize: limit },
        new File(["test"], name, { type: "image/png" }),
      ),
    );
    assert.equal(calls.length, 0);
  }
});
test("fail closed before a PUT requiring unconfigured or unsupported signed headers", async () => {
  for (const [names, config] of [
    [signed, { cacheControl: deployed.cacheControl }],
    [signed, { signedMaxSize: deployed.maxSize }],
    // A local limit is not a signed value.
    [signed, { cacheControl: deployed.cacheControl, maxFileSize: 157286400 }],
    [
      signed + ";authorization",
      { cacheControl: deployed.cacheControl, signedMaxSize: deployed.maxSize },
    ],
  ] as const) {
    const calls: Request[] = [];
    await assert.rejects(probe(calls, names, config));
    assert.equal(calls.length, 1);
  }
});
test("media settings must be the exact signer values: no blanks, padding or reformatting", () => {
  for (const settings of [
    {},
    { ...deployed, origin: "" },
    { ...deployed, origin: "http://storage.example.invalid" },
    { ...deployed, origin: storage + "/bucket" },
    { ...deployed, cacheControl: "" },
    { ...deployed, cacheControl: " public,max-age=31536000" },
    { ...deployed, cacheControl: "public\r\nx: y" },
    { ...deployed, maxSize: "" },
    { ...deployed, maxSize: "157,286,400" },
    { ...deployed, maxSize: "0157286400" },
    { ...deployed, maxSize: "1.5e8" },
  ])
    assert.equal(mediaPolicy(settings).ok, false, JSON.stringify(settings));
});
test("a release build without the media origin or exact signed values fails visibly", async () => {
  const complete = {
    NEXT_PUBLIC_API_URL: "https://api.example.invalid",
    NEXT_PUBLIC_FIREBASE_API_KEY: "key",
    NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "example.firebaseapp.com",
    NEXT_PUBLIC_FIREBASE_APP_ID: "app",
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: "project",
    NEXT_PUBLIC_MEDIA_ORIGIN: storage,
    NEXT_PUBLIC_MEDIA_CACHE_CONTROL: deployed.cacheControl,
    NEXT_PUBLIC_MEDIA_MAX_SIZE: deployed.maxSize,
  };
  // These reserved names are fixture values: only an explicit fixture build accepts them (J2).
  assert.deepEqual(releaseProblems(complete, { fixture: true }), []);
  for (const name of [
    "NEXT_PUBLIC_MEDIA_ORIGIN",
    "NEXT_PUBLIC_MEDIA_CACHE_CONTROL",
    "NEXT_PUBLIC_MEDIA_MAX_SIZE",
  ])
    assert.match(
      releaseProblems({ ...complete, [name]: undefined }).join("\n"),
      new RegExp(name),
    );
  const saved = { ...process.env };
  try {
    Object.assign(process.env, complete, {
      EB_RELEASE_BUILD: "1",
      EB_FIXTURE_BUILD: "1",
    });
    delete process.env.NEXT_PUBLIC_MEDIA_MAX_SIZE;
    const { default: nextConfig } = await import("../next.config");
    assert.throws(
      () => nextConfig(PHASE_PRODUCTION_BUILD),
      /NEXT_PUBLIC_MEDIA_MAX_SIZE/,
    );
    // Development and test builds stay buildable; their pickers say storage is not configured.
    delete process.env.EB_RELEASE_BUILD;
    assert.ok(nextConfig(PHASE_PRODUCTION_BUILD));
  } finally {
    for (const name of Object.keys(process.env))
      if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  }
});
