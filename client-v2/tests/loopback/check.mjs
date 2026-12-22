import { build } from "esbuild";
import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
const origin = "http://127.0.0.1:3478";
assert.ok(existsSync("src/browser/inbox.ts"), "no notification transport yet");
const js = await build({
  entryPoints: ["tests/loopback/driver.ts"],
  bundle: true,
  format: "iife",
  write: false,
  platform: "browser",
  globalName: "fixture",
});
const host = spawn(
  "dotnet",
  ["tests/loopback/bin/Debug/net10.0/Loopback.dll"],
  { stdio: "inherit" },
);
let browser;
try {
  for (let i = 0; i < 60; i++) {
    if (host.exitCode !== null) throw Error("Loopback host exited");
    try {
      await fetch(origin);
      break;
    } catch {
      await delay(200);
    }
  }
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(14000);
  await page.goto(origin);
  await page.evaluate(() => {
    const active = new Set();
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        active.add(this);
        this.addEventListener("close", () => active.delete(this));
      }
    };
    window.drop = () => {
      const n = active.size;
      for (const socket of active) socket.close(4000, "local transport test");
      return n;
    };
  });
  await page.addScriptTag({ content: js.outputFiles[0].text });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let sockets = 0;
  page.on("websocket", () => sockets++);
  const publish = async (id) =>
    assert.ok((await fetch(origin + "/publish/" + id, { method: "POST" })).ok);
  const waitFor = async (id) =>
    page.waitForFunction((key) => window.fixture.both(key), id);
  await page.evaluate(() => window.fixture.connect());
  await page.waitForFunction(() => window.fixture.joining());
  await publish("join-gap");
  await waitFor("join-gap");
  await publish("live");
  await waitFor("live");
  assert.equal(sockets, 2);
  console.log(
    "PASS actual ASP.NET Core hubs: delayed join, history and live delivery",
  );
  await page.evaluate(() => window.fixture.rotate());
  await page.waitForFunction(() => window.fixture.joining());
  await publish("rejoin-gap");
  await waitFor("rejoin-gap");
  await publish("after");
  await waitFor("after");
  assert.equal(sockets, 4);
  assert.deepEqual(await page.evaluate(() => window.fixture.counts()), [4, 4]);
  assert.equal(
    await page.evaluate(() => window.drop()),
    2,
    "both hubs must use WebSockets, not fallback transports",
  );
  await page.waitForFunction(() => window.fixture.joining());
  await publish("reconnect-gap");
  await waitFor("reconnect-gap");
  await publish("reconnected");
  await waitFor("reconnected");
  assert.equal(sockets, 6);
  assert.deepEqual(await page.evaluate(() => window.fixture.counts()), [6, 6]);
  await page.evaluate(() => window.fixture.close());
  await publish("after-logout");
  await page.evaluate(() => window.fixture.tick());
  assert.deepEqual(await page.evaluate(() => window.fixture.counts()), [0, 0]);
  console.log(
    "PASS session replacement, forced socket loss, reconnect and logout on both hubs",
  );
  const ungranted = `${origin}/eb413-media/00000000-0000-0000-0000-000000000000`;
  const rejected = await page.request.put(ungranted, { data: "ungranted" });
  assert.equal(rejected.status(), 403, "an unsigned PUT must be refused");
  assert.equal((await page.request.get(ungranted)).status(), 404);
  const video = execFileSync("ffmpeg", [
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
  const result = await page.evaluate(
    (data) => window.fixture.media(data),
    video.toString("base64"),
  );
  // The server's S3Service signed both mismatched values; SigV4 refused them like S3 would.
  assert.deepEqual(result.rejected, [
    "Storage did not confirm the upload",
    "Storage did not confirm the upload",
  ]);
  assert.equal(result.width, 100);
  assert.ok(result.time > 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS S3Service presign with SigV4-checked PUT (exact signed values), readback, image decode, advancing WebM and removal",
    result,
  );
} finally {
  await browser?.close();
  host.kill();
}
