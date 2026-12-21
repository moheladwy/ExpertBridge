import assert from "node:assert/strict";
import test from "node:test";
import { asyncEvent } from "../src/features/async-event";

test("an async event starts synchronously and forwards eventual errors", async () => {
  const failure = new Error("unexpected failure");
  const observed = Promise.withResolvers<unknown>();
  let handled: string | undefined;
  const handler = asyncEvent(async (event: string) => {
    handled = event;
    await Promise.resolve();
    throw failure;
  }, observed.resolve);
  assert.equal(handler("submit"), undefined);
  assert.equal(handled, "submit");
  assert.equal(await observed.promise, failure);
});
