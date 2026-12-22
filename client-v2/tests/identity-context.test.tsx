// J17 identity and activity context; J18 bilingual interests; J21 theme and password reveal.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, test } from "node:test";
import * as React from "react";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as contract from "../src/contracts/profile";
import { reconcile } from "../src/browser/bootstrap";
import * as onboarding from "../src/browser/onboarding";
import type { Session } from "../src/browser/session";

// New modules and exports load lazily so each regression fails on its own assertion.
type Interests = typeof import("../src/contracts/interests");
const interestsModule = import("../src/contracts/interests").catch(
  () => ({}) as Interests,
);
type Theme = typeof import("../src/browser/theme-choice");
const themeModule = import("../src/browser/theme-choice").catch(
  () => ({}) as Theme,
);
const { projectHistoryComment, projectPerson, projectProfile } = contract;
const profilePhoto = (v: unknown) => contract.profilePhoto(v);

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new () => { window: Window & typeof globalThis };
};
const { window } = new JSDOM();
Object.assign(globalThis, { window, document: window.document });
afterEach(cleanup);
after(() => window.close());

const P = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
const google = "https://lh3.googleusercontent.com/a/photo=s96-c";

test("J17: only approved https provider or bucket photos are displayed", () => {
  assert.equal(profilePhoto(google), google);
  assert.equal(
    profilePhoto("https://expertbridge-media.s3.amazonaws.com/profile-1"),
    "https://expertbridge-media.s3.amazonaws.com/profile-1",
  );
  for (const bad of [
    "http://lh3.googleusercontent.com/a",
    "https://evil.example/googleusercontent.com",
    "https://googleusercontent.com.evil.example/a",
    "javascript:alert(1)",
    "https://user:pw@lh3.googleusercontent.com/a",
    "https://lh3.googleusercontent.com:8443/a",
    "",
    42,
  ])
    assert.equal(profilePhoto(bad), null, String(bad));
  const p = projectProfile({
    id: P,
    firstName: "Dina",
    profilePictureUrl: google,
  });
  assert.equal(p.photo, google);
  assert.equal(
    projectProfile({ id: P, profilePictureUrl: "data:x" }).photo,
    null,
  );
});

test("J17: people results carry the handle and photo, never contact fields", () => {
  const person = projectPerson({
    id: P,
    firstName: "Dina",
    lastName: "Fathy",
    username: "dina.f",
    email: "dina@private.example",
    phoneNumber: "+201555000111",
    profilePictureUrl: google,
  });
  assert.equal(person.username, "dina.f");
  assert.equal(person.photo, google);
  assert.doesNotMatch(JSON.stringify(person), /private\.example|\+2015/);
});

test("J17: question totals are post-only and answers keep their own score", () => {
  const p = projectProfile({
    id: P,
    postsUpvotes: 10,
    postsDownvotes: 2,
    commentsUpvotes: 7,
    commentsDownvotes: 3,
  });
  assert.deepEqual([p.upvotes, p.downvotes, p.answerScore], [10, 2, 4]);
  const c = projectHistoryComment({
    id: P,
    content: "Use a steel bar",
    upvotes: 5,
    downvotes: 1,
  });
  assert.equal(c.score, 4);
});

test("J17: identity reconciliation forwards an approved provider photo only", async () => {
  const bodies: Record<string, unknown>[] = [];
  const send = async (req: Request) => {
    bodies.push(JSON.parse(await req.text()));
    return new Response("{}", { status: 200 });
  };
  const principal = (uid: string, photoURL: string | null) => ({
    uid,
    email: uid + "@example.invalid",
    emailVerified: true,
    photoURL,
    getIdToken: async () => "t",
  });
  const { SessionOwner } = await import("../src/browser/session");
  await reconcile(
    new SessionOwner().begin(principal("photo-1", google)),
    "http://127.0.0.1:3472",
    send,
  );
  await reconcile(
    new SessionOwner().begin(
      principal("photo-2", "https://tracker.example/p.png"),
    ),
    "http://127.0.0.1:3472",
    send,
  );
  assert.equal(bodies[0].profilePictureUrl, google);
  assert.equal(Object.hasOwn(bodies[1], "profilePictureUrl"), false);
});

test("J17: relative times expose the exact date and time accessibly", async () => {
  const { ExactTime, exactTime } = await import("../src/features/exact-time");
  const iso = "2026-12-20T09:05:00Z";
  const view = render(<ExactTime iso={iso} label={() => "1d ago"} />);
  const time = view.container.querySelector("time");
  assert.ok(time);
  assert.equal(time.getAttribute("datetime"), iso);
  assert.equal(time.getAttribute("title"), exactTime(iso));
  assert.match(time.textContent ?? "", /^1d ago \(December 20, 2026/);
});

// A catalog longer than the first 40 shown, with Arabic aliases.
const rows = Array.from({ length: 60 }, (_, i) => ({
  tagId: "t" + i,
  englishName: i === 54 ? "Carpentry" : `Topic ${i + 1}`,
  arabicName: i === 54 ? "النِّجارة" : `موضوع ${i + 1}`,
  description: "",
}));

test("J18: the whole catalog is kept with Arabic aliases and matched in both languages", async () => {
  const { projectInterests, matchInterests, canonicalInterest } =
    await interestsModule;
  const catalog = projectInterests([...rows, rows[54], { englishName: "" }]);
  assert.equal(catalog.length, 60);
  assert.deepEqual(catalog[54], { name: "carpentry", arabic: "النِّجارة" });
  // Item 55, beyond the first 40, by English and by Arabic without diacritics.
  assert.deepEqual(matchInterests(catalog, "CARP"), [catalog[54]]);
  assert.deepEqual(matchInterests(catalog, "نجارة"), [catalog[54]]);
  assert.equal(canonicalInterest(catalog, "  النجارة "), "carpentry");
  assert.equal(canonicalInterest(catalog, "Carpentry"), "carpentry");
  assert.equal(canonicalInterest(catalog, "  Joinery  "), "joinery");
  const session = {
    uid: "u",
    signal: new AbortController().signal,
    token: async () => "t",
    assertCurrent() {},
  } as unknown as Session;
  const loaded = await onboarding.loadInterests(
    session,
    "http://127.0.0.1:3472",
    async () =>
      new Response(JSON.stringify(rows), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  );
  assert.equal(loaded.length, 60);
  assert.equal(loaded[54].arabic, "النِّجارة");
});

test("J18: submissions are canonical, deduplicated and 5–20 topics", async () => {
  const { projectInterests, interestSelection } = await interestsModule;
  const catalog = projectInterests(rows);
  const picked = [
    "النجارة",
    "carpentry",
    "Topic 1",
    "موضوع 2",
    "topic 3",
    "Joinery",
  ];
  const selection = interestSelection(catalog, picked);
  assert.deepEqual(selection, {
    ok: true,
    tags: ["carpentry", "topic 1", "topic 2", "topic 3", "joinery"],
  });
  assert.equal(interestSelection(catalog, picked.slice(0, 5)).ok, false);
  const twentyOne = Array.from({ length: 21 }, (_, i) => `Topic ${i + 1}`);
  assert.deepEqual(interestSelection(catalog, twentyOne.slice(0, 20)).ok, true);
  assert.equal(interestSelection(catalog, twentyOne).ok, false);
  const sent: unknown[] = [];
  const session = {
    uid: "u",
    signal: new AbortController().signal,
    token: async () => "t",
    assertCurrent() {},
  } as unknown as Session;
  const send = async (req: Request) => {
    sent.push(JSON.parse(await req.text()));
    return new Response("{}", { status: 200 });
  };
  assert.equal(
    await onboarding.saveInterests(
      session,
      "http://127.0.0.1:3472",
      picked,
      send,
      catalog,
    ),
    "ok",
  );
  assert.deepEqual(sent, [
    { tags: ["carpentry", "topic 1", "topic 2", "topic 3", "joinery"] },
  ]);
  assert.equal(
    await onboarding.saveInterests(
      session,
      "http://127.0.0.1:3472",
      twentyOne,
      send,
      catalog,
    ),
    "invalid",
  );
  assert.equal(sent.length, 1);
});

function store(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

test("J21: System is a real choice; a legacy choice applies only without a v2 choice", async () => {
  const theme = await themeModule;
  const s = store();
  assert.equal(theme.storedTheme(s), "system");
  theme.saveTheme(s, "dark");
  assert.equal(theme.storedTheme(s), "dark");
  theme.saveTheme(s, "system");
  assert.equal(theme.storedTheme(s), "system");
  assert.equal(theme.isDarkTheme("system", true), true);
  assert.equal(theme.isDarkTheme("system", false), false);
  assert.equal(theme.isDarkTheme("light", true), false);
  // Legacy: honored once when there is no v2 key, ignored otherwise.
  const legacy = store({ "vite-ui-theme": "dark" });
  assert.equal(theme.migrateTheme(legacy), true);
  assert.equal(theme.storedTheme(legacy), "dark");
  const both = store({ "vite-ui-theme": "dark", "span.theme": "light" });
  assert.equal(theme.migrateTheme(both), false);
  assert.equal(theme.storedTheme(both), "light");
  const junk = store({ "vite-ui-theme": "purple" });
  assert.equal(theme.migrateTheme(junk), false);
  assert.equal(theme.storedTheme(junk), "system");
  // Refused storage still holds the explicit choice for this page.
  const refusing = {
    getItem: () => null,
    setItem: () => {
      throw Error("quota");
    },
  };
  assert.equal(theme.saveTheme(refusing, "light"), false);
  assert.equal(theme.storedTheme(refusing), "light");
  theme.saveTheme(store(), "system");
});

test("J21: password and confirmation fields have independent keyboard reveal toggles", async () => {
  const { FormField } = await import("../src/features/account/field");
  const user = userEvent.setup({ document: window.document });
  const view = render(
    <form>
      <FormField label="Create password" type="password" defaultValue="a" />
      <FormField label="Confirm password" type="password" defaultValue="b" />
      <FormField label="Email address" type="email" />
    </form>,
  );
  const create = view.getByLabelText("Create password") as HTMLInputElement;
  const confirm = view.getByLabelText("Confirm password") as HTMLInputElement;
  assert.equal(create.type, "password");
  // Exactly two toggles: none for the email field, and their names never label the inputs.
  assert.equal(view.getAllByRole("button").length, 2);
  const showCreate = view.getByRole("button", { name: "Show create password" });
  assert.equal(showCreate.getAttribute("type"), "button");
  showCreate.focus();
  await user.keyboard("{Enter}");
  assert.equal(create.type, "text");
  assert.equal(confirm.type, "password");
  await user.click(view.getByRole("button", { name: "Show confirm password" }));
  assert.equal(confirm.type, "text");
  await user.click(view.getByRole("button", { name: "Hide create password" }));
  assert.equal(create.type, "password");
  assert.equal(confirm.type, "text");
});
