// J1, J14, J32: profile edits never collect contact data, never reshape skills and never
// report a change the API ignored.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as contract from "../src/contracts/profile";
import * as profiles from "../src/browser/profiles";
import type { Session } from "../src/browser/session";

const P = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
const long64 =
  "Structural timber framing and load-bearing joinery assessment AB";
const many = Array.from({ length: 75 }, (_, i) => `Skill ${i + 1}`);
const stored = {
  id: P,
  firstName: "Dina",
  lastName: "Fathy",
  email: "dina@private.example",
  phoneNumber: "+201555000111",
  username: "dina",
  jobTitle: "Interior architect",
  bio: "I plan home libraries.",
  skills: ["Marketing, Sales", long64, ...many],
};
const session = {
  uid: "u",
  key: '["u",1]',
  emailVerified: true,
  signal: new AbortController().signal,
  token: async () => "t",
  assertCurrent() {},
} as unknown as Session;
function transport(reply: (req: Request, body: unknown) => unknown) {
  const calls: { req: Request; body: unknown }[] = [];
  const send = async (req: Request) => {
    const body = req.body ? JSON.parse(await req.text()) : undefined;
    calls.push({ req, body });
    return new Response(JSON.stringify(reply(req, body)), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { calls, send };
}

test("J1: the owner's profile and its PUT never carry a phone number", async () => {
  const own = contract.projectOwnProfile(stored);
  assert.equal("phoneNumber" in own, false);
  assert.doesNotMatch(JSON.stringify(own), /\+201555000111|private\.example/);
  const form = contract.toProfileForm(own);
  assert.equal("phoneNumber" in form, false);
  const { calls, send } = transport((_req, body) => ({
    ...stored,
    ...(body as object),
  }));
  // Even a caller that smuggles a phone field into the form cannot send it.
  await profiles.updateProfile(
    session,
    "http://127.0.0.1:3472",
    { ...form, phoneNumber: "+201555000999" } as contract.ProfileForm,
    send,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].req.method, "PUT");
  assert.equal(Object.hasOwn(calls[0].body as object, "phoneNumber"), false);
  assert.doesNotMatch(JSON.stringify(calls[0].body), /\+2015/);
});

test("J14: skills survive an unrelated edit exactly — commas, 64 characters, 77 items", async () => {
  const own = contract.projectOwnProfile(stored);
  assert.deepEqual(own.skills, stored.skills);
  const form = { ...contract.toProfileForm(own), bio: "Now also restoring." };
  const { calls, send } = transport((_req, body) => ({
    ...stored,
    ...(body as object),
  }));
  const saved = await profiles.updateProfile(
    session,
    "http://127.0.0.1:3472",
    form,
    send,
  );
  const body = calls[0].body as { skills: string[] };
  assert.deepEqual(body.skills, stored.skills);
  assert.equal(body.skills[0], "Marketing, Sales");
  assert.equal(body.skills[1].length, 64);
  assert.deepEqual(saved.skills, stored.skills);
  assert.deepEqual(contract.unsavedFields(form, saved), []);
});

test("J14: adding a skill keeps it whole and rejects duplicates by the API's rule", () => {
  const added = contract.addSkill(["Oak"], "  Marketing, Sales ");
  assert.deepEqual(added, { skills: ["Oak", "Marketing, Sales"] });
  assert.ok("error" in contract.addSkill(["Oak"], "oak"));
  assert.ok("error" in contract.addSkill([], "x".repeat(257)));
  assert.deepEqual(contract.addSkill([], "x".repeat(256)), {
    skills: ["x".repeat(256)],
  });
  assert.ok("error" in contract.addSkill([], "   "));
});

test("J14: username lookup failure is not availability", async () => {
  const failing = async () => new Response("{}", { status: 503 });
  await assert.rejects(
    profiles.usernameAvailable(
      session,
      "http://127.0.0.1:3472",
      "free.name",
      failing,
    ),
  );
  const odd = async () =>
    new Response(JSON.stringify("yes"), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  await assert.rejects(
    profiles.usernameAvailable(
      session,
      "http://127.0.0.1:3472",
      "free.name",
      odd,
    ),
  );
});

test("J14: history pages append once, in order, and page 1 replaces", () => {
  const r = (id: string) => ({ id });
  const first = contract.mergePage([], 1, [r("a"), r("b")]);
  const second = contract.mergePage(first, 2, [r("b"), r("c")]);
  assert.deepEqual(
    second.map((x) => x.id),
    ["a", "b", "c"],
  );
  // A duplicated (retried) page adds nothing.
  assert.deepEqual(contract.mergePage(second, 2, [r("b"), r("c")]), second);
  assert.deepEqual(
    contract.mergePage(second, 1, [r("z")]).map((x) => x.id),
    ["z"],
  );
});

test("J32: only the username can't be cleared; clearing job title or bio sends an empty string (#472)", () => {
  const own = contract.projectOwnProfile(stored);
  const base = contract.toProfileForm(own);
  const errors = contract.validateProfile({ ...base, username: "  " }, own);
  assert.match(errors.username ?? "", /can’t be removed/);
  for (const k of ["jobTitle", "bio"] as const) {
    const cleared = { ...base, [k]: "  " };
    assert.deepEqual(contract.validateProfile(cleared, own), {}, k);
    // The API clears a field sent as "" and keeps one that is left out.
    assert.equal(contract.profileBody(cleared)[k], "", k);
  }
  const body = contract.profileBody({ ...base, username: "" });
  assert.equal(Object.hasOwn(body, "username"), false);
});

test("untouched job title and bio are left out, so a newer value saved elsewhere survives (#472)", () => {
  const own = contract.projectOwnProfile(stored);
  const base = contract.toProfileForm({ ...own, bio: "", jobTitle: "" });
  const untouched = contract.profileBody(
    { ...base, firstName: "Renamed" },
    base,
  );
  assert.equal(Object.hasOwn(untouched, "bio"), false);
  assert.equal(Object.hasOwn(untouched, "jobTitle"), false);
  const edited = contract.profileBody({ ...base, bio: "New bio" }, base);
  assert.equal(edited.bio, "New bio");
  const filled = contract.toProfileForm(own);
  assert.equal(contract.profileBody({ ...filled, bio: " " }, filled).bio, "");
  // Left-out fields aren't reported as unsaved whatever the readback holds.
  assert.deepEqual(
    contract.unsavedFields(
      { ...base, firstName: "Renamed" },
      { ...own, firstName: "Renamed" },
      base,
    ),
    [],
  );
});

test("J32: a readback that ignored a change is reported, not called saved", () => {
  const own = contract.projectOwnProfile(stored);
  const sent = {
    ...contract.toProfileForm(own),
    jobTitle: "Furniture maker",
    skills: ["Oak"],
  };
  // The API stores skills lowercase; that is not an unsaved change.
  const readback = contract.projectOwnProfile({
    ...stored,
    jobTitle: "Interior architect",
    skills: ["oak"],
  });
  assert.deepEqual(contract.unsavedFields(sent, readback), ["job title"]);
  const dropped = contract.projectOwnProfile({ ...stored, skills: [] });
  assert.deepEqual(
    contract.unsavedFields(
      { ...contract.toProfileForm(own), skills: ["Oak"] },
      dropped,
    ),
    ["skills"],
  );
});
