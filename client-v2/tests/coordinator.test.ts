import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
const user = {
  uid: "one",
  email: "one@example.invalid",
  emailVerified: true,
  getIdToken: async () => "synthetic",
  metadata: { lastSignInTime: "now" },
};
test("routine token events retain generation; replacement, resume and sign-out fence private views", async () => {
  assert.ok(existsSync("src/browser/coordinator.ts"), "no coordinator");
  const { coordinator } = await import("../src/browser/coordinator");
  const states: string[] = [];
  const signals: AbortSignal[] = [];
  const runtime = coordinator(
    "https://api.example.invalid",
    (state) => {
      states.push(state.kind);
      if (state.kind === "ready") signals.push(state.session.signal);
    },
    async () =>
      Response.json({
        id: "worker",
        email: user.email,
        isOnboarded: true,
        isBanned: false,
      }),
  );
  assert.deepEqual(states, []);
  await runtime.observe(user);
  await runtime.observe(user);
  assert.deepEqual(states, ["checking", "ready"]);
  const again = { ...user };
  const next = runtime.observe(again);
  assert.ok(signals[0].aborted);
  await next;
  assert.equal(signals.length, 2);
  runtime.suspend();
  assert.ok(signals[1].aborted);
  await runtime.observe(again);
  assert.equal(signals.length, 2);
  await runtime.resume(again);
  assert.equal(signals.length, 3);
  await runtime.observe(null);
  assert.ok(signals[2].aborted);
  assert.equal(states.at(-1), "guest");
  runtime.dispose();
  await runtime.observe(user);
  assert.equal(states.at(-1), "guest");
});
