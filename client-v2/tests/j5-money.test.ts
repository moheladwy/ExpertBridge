// #413 J5: one strict money parser from the field to the serialized request in every flow.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as jobs from "../src/browser/jobs";
import { ApiFailure } from "../src/browser/api";
import type { Session } from "../src/browser/session";

// Loaded lazily so the transport assertions run even where the parser module is absent.
const money = () => import("../src/contracts/money");

const J = "424dc474-4537-4064-95d8-798dc2c80574";
const W = "8f5a6c1e-1b2c-4d3e-8f90-123456789abd";
const api = "http://127.0.0.1:3472";
const session = {
  uid: "u1",
  emailVerified: true,
  signal: new AbortController().signal,
  token: async () => "tok",
  assertCurrent() {},
} as unknown as Session;
function recorder(body: unknown = {}) {
  const calls: Request[] = [];
  return {
    calls,
    send: async (req: Request) => {
      calls.push(req);
      return Response.json(body);
    },
  };
}
const posting = {
  id: J,
  title: "Build oak bookshelves",
  content: "one two three four five six seven eight nine ten",
  author: { id: W, firstName: "Nour" },
  budget: 12.5,
  area: "Maadi",
};
const content = posting.content;
const offer = {
  id: J,
  title: "t",
  description: "d",
  budget: 12.5,
  area: "Maadi",
};

// One amount per row: what the member typed, and the amount each flow may send (null: refuse).
const cases: [string, number | null, number | null][] = [
  // [typed, bid/offer (min $0), job budget (min $1)]
  ["12.50", 12.5, 12.5],
  ["$12.50", 12.5, 12.5],
  ["1,250.50", 1250.5, 1250.5],
  ["12,50", null, null],
  ["10 20", null, null],
  ["1.250,00", null, null],
  ["$12.5x", null, null],
  ["USD 12", null, null],
  ["12.505", null, null],
  ["1,25,000", null, null],
  ["-5", null, null],
  ["0", 0, null],
  ["0.99", 0.99, null],
  ["1", 1, 1],
  ["1000000", 1_000_000, 1_000_000],
  ["1,000,000.00", 1_000_000, 1_000_000],
  ["1000000.01", null, null],
];

async function sent(
  run: (send: (req: Request) => Promise<Response>) => Promise<unknown>,
  body: unknown = {},
) {
  const r = recorder(body);
  try {
    await run(r.send);
  } catch (error) {
    assert.ok(error instanceof ApiFailure && error.kind === "invalid");
    assert.equal(r.calls.length, 0, "a refused amount is never sent");
    return null;
  }
  assert.equal(r.calls.length, 1);
  return (await r.calls[0].json()) as Record<string, unknown>;
}

test("apply serializes exactly the amount it displays, or refuses before transport", async () => {
  const serialized: [string, number][] = [];
  for (const [typed, expected] of cases) {
    const body = await sent((send) =>
      jobs.apply(
        session,
        api,
        J,
        { offeredCost: typed, coverLetter: "" },
        send,
      ),
    );
    assert.equal(body?.offeredCost ?? null, expected, `bid ${typed}`);
    if (body) serialized.push([typed, body.offeredCost as number]);
  }
  const { formatAmount, readMoney } = await money();
  for (const [typed, value] of serialized) {
    const shown = readMoney(typed, { min: 0, max: 1_000_000 });
    assert.ok(shown.ok);
    assert.equal(shown.display, formatAmount(value), `display ${typed}`);
  }
});

test("job create and edit budgets use the same parser with the $1 floor", async () => {
  for (const [typed, , expected] of cases) {
    const form = { title: posting.title, budget: typed, area: "", content };
    const created = await sent(
      (send) => jobs.createJob(session, api, form, [], send),
      posting,
    );
    assert.equal(created?.budget ?? null, expected, `create ${typed}`);
    const edited = await sent(
      (send) =>
        jobs.editJob(session, api, J, { ...form, budget: "850" }, form, send),
      posting,
    );
    assert.equal(edited?.budget ?? null, expected, `edit ${typed}`);
  }
});

test("direct offers use the same parser and bounds as bids", async () => {
  for (const [typed, expected] of cases) {
    const body = await sent(
      (send) =>
        jobs.sendOffer(
          session,
          api,
          W,
          {
            title: "Shelves",
            description: "Oak",
            area: "Maadi",
            budget: typed,
          },
          send,
        ),
      offer,
    );
    assert.equal(body?.budget ?? null, expected, `offer ${typed}`);
  }
});

test("refusals explain the ambiguity instead of guessing", async () => {
  const { readMoney } = await money();
  const bounds = { min: 0, max: 1_000_000 };
  const error = (s: string) => {
    const r = readMoney(s, bounds);
    return r.ok ? "" : r.error;
  };
  assert.match(error("12,50"), /dot for cents/);
  assert.match(error("10 20"), /spaces/);
  assert.match(error("12.505"), /two digits/);
  assert.match(error("1000000.01"), /\$0\.00 to \$1,000,000\.00/);
  const ok = readMoney("1,250.5", bounds);
  assert.deepEqual(ok, { ok: true, value: 1250.5, display: "$1,250.50" });
});
