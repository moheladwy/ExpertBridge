import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { afterEach, test } from "node:test";
import { cleanup, render, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new () => { window: Window & typeof globalThis };
};
const { window } = new JSDOM();
Object.assign(globalThis, { window, document: window.document });
afterEach(cleanup);

const user = () => userEvent.setup({ document: window.document });

test("Card gives the record link and a secondary action separate keyboard stops", async () => {
  const { Card } = await import("../src/design-system/records");
  const events: string[] = [];
  const view = render(
    <Card
      eyebrow="MAADI / CARPENTRY"
      heading="Build oak bookshelves"
      href="/job/shelves"
      meta="EGP 3,500 · 3 applications"
      actions={<button onClick={() => events.push("save")}>Save</button>}
    />,
  );
  const card = view.getByRole("article");
  const link = view.getByRole("link", { name: "Build oak bookshelves" });
  const save = view.getByRole("button", { name: "Save" });
  assert.equal(card.getAttribute("data-span"), "Card");
  assert.equal(link.getAttribute("href"), "/job/shelves");
  assert.ok(
    view.getByRole("heading", { name: "Build oak bookshelves" }).contains(link),
  );
  assert.ok(!link.contains(save));
  const keyboard = user();
  await keyboard.tab();
  assert.equal(window.document.activeElement, link);
  await keyboard.tab();
  assert.equal(window.document.activeElement, save);
  await keyboard.keyboard("{Enter}");
  assert.deepEqual(events, ["save"]);
});

test("Card does not invoke its primary action when disabled or loading", async () => {
  const { Card } = await import("../src/design-system/records");
  const events: string[] = [];
  const onOpen = () => events.push("open");
  const view = render(<Card heading="Record" onOpen={onOpen} disabled />);
  const pointer = user();
  await pointer.click(view.getByRole("button", { name: "Record" }));
  assert.deepEqual(events, []);
  view.rerender(<Card heading="Record" onOpen={onOpen} loading />);
  assert.equal(view.getByRole("status").textContent, "Loading…");
  assert.equal(view.queryByRole("button", { name: "Record" }), null);
  view.rerender(<Card heading="Record" onOpen={onOpen} />);
  await pointer.click(view.getByRole("button", { name: "Record" }));
  assert.deepEqual(events, ["open"]);
});

test("List retains keyed rows while requesting or retrying the next cursor", async () => {
  const { List } = await import("../src/design-system/records");
  const calls: (string | null)[] = [];
  const props = {
    items: [
      {
        id: "nh",
        heading: "Nour Hassan",
        meta: "Carpenter · Maadi",
        avatar: "NH",
        href: "/profile/nh",
      },
    ],
    cursor: "next-cursor",
    hasNextPage: true,
    onLoadMore: (cursor: string | null) => calls.push(cursor),
    onRetry: () => calls.push("retry"),
  };
  const pointer = user();
  const view = render(<List {...props} />);
  const item = view.getByRole("listitem");
  assert.equal(
    view.getByRole("list").parentElement?.getAttribute("data-span"),
    "List",
  );
  await pointer.click(view.getByRole("button", { name: "Load more" }));
  assert.deepEqual(calls, ["next-cursor"]);
  view.rerender(<List {...props} loading />);
  assert.equal(view.getByRole("status").textContent, "Loading…");
  await pointer.click(view.getByRole("button", { name: "Load more" }));
  assert.deepEqual(calls, ["next-cursor"]);
  assert.equal(view.getByRole("listitem"), item);
  view.rerender(<List {...props} error="Could not load more results." />);
  assert.equal(
    view.getByRole("alert").textContent,
    "Could not load more results.",
  );
  await pointer.click(view.getByRole("button", { name: "Retry" }));
  assert.equal(view.getByRole("listitem"), item);
  assert.deepEqual(calls, ["next-cursor", "retry"]);
});

test("List distinguishes initial loading, an initial error, and an empty result", async () => {
  const { List } = await import("../src/design-system/records");
  const view = render(<List items={[]} loading />);
  assert.equal(view.getByRole("status").textContent, "Loading…");
  assert.equal(view.queryByText("No results."), null);
  view.rerender(<List items={[]} error="Could not load results." />);
  assert.equal(view.getByRole("alert").textContent, "Could not load results.");
  assert.equal(view.queryByText("No results."), null);
  view.rerender(<List items={[]} empty="No carpenters match your search." />);
  assert.equal(
    view.getByRole("status").textContent,
    "No carpenters match your search.",
  );
  assert.equal(view.queryByRole("button", { name: "Load more" }), null);
});

const rows = [{ id: "P-1084", status: "Pending · قيد المراجعة" }];
const columns = [
  {
    id: "post",
    header: "Post",
    render: (row: (typeof rows)[number]) => row.id,
  },
  {
    id: "status",
    header: "Status",
    render: (row: (typeof rows)[number]) => row.status,
    sortable: true,
  },
];
const tableData = {
  columns,
  rows,
  rowKey: (row: (typeof rows)[number]) => row.id,
  caption: "Moderation records",
};

test("Table associates data with column and row headers and includes a visual phone label", async () => {
  const { Table } = await import("../src/design-system/records");
  const view = render(<Table {...tableData} />);
  const table = view.getByRole("table", { name: "Moderation records" });
  const header = view.getByRole("columnheader", { name: "Status" });
  const rowHeader = view.getByRole("rowheader", { name: "P-1084" });
  const value = view.getByRole("cell", { name: "Pending · قيد المراجعة" });
  assert.equal(table.parentElement?.getAttribute("data-span"), "Table");
  assert.equal(header.getAttribute("scope"), "col");
  assert.equal(rowHeader.getAttribute("scope"), "row");
  assert.deepEqual(value.getAttribute("headers")?.split(" "), [
    header.id,
    rowHeader.id,
  ]);
  assert.equal(
    value.querySelector('[aria-hidden="true"]')?.textContent,
    "Status",
  );
});

test("Table keeps sort and page requests controlled and respects page boundaries", async () => {
  const { Table } = await import("../src/design-system/records");
  const requests: unknown[] = [];
  const props = {
    ...tableData,
    sort: { columnId: "status", direction: "ascending" as const },
    onSort: (sort: unknown) => requests.push(sort),
    pagination: {
      page: 1,
      pageCount: 2,
      onPageChange: (page: number) => requests.push(page),
    },
  };
  const view = render(<Table {...props} />);
  assert.equal(
    view
      .getByRole("columnheader", { name: "Status" })
      .getAttribute("aria-sort"),
    "ascending",
  );
  assert.equal(
    view
      .getByRole("navigation", { name: "Table pagination" })
      .textContent?.includes("Page 1 of 2"),
    true,
  );
  const pointer = user();
  await pointer.click(view.getByRole("button", { name: "Previous" }));
  await pointer.click(view.getByRole("button", { name: "Status" }));
  await pointer.click(view.getByRole("button", { name: "Next" }));
  assert.deepEqual(requests, [
    { columnId: "status", direction: "descending" },
    2,
  ]);
  view.rerender(<Table {...props} loading />);
  await pointer.click(view.getByRole("button", { name: "Next" }));
  assert.equal(requests.length, 2);
});

test("Table distinguishes an empty dataset from a recoverable failure", async () => {
  const { Table } = await import("../src/design-system/records");
  let retries = 0;
  const view = render(
    <Table {...tableData} rows={[]} empty="No records match." />,
  );
  assert.equal(view.getByRole("status").textContent, "No records match.");
  view.rerender(
    <Table
      {...tableData}
      rows={[]}
      error="Records unavailable."
      onRetry={() => ++retries}
    />,
  );
  assert.equal(view.getByRole("alert").textContent, "Records unavailable.");
  await user().click(view.getByRole("button", { name: "Retry" }));
  assert.equal(retries, 1);
});

test("Media pairs a described image with its caption and restores it after a failed request", async () => {
  const { Media } = await import("../src/design-system/records");
  let retries = 0;
  const alt = "A front elevation of three oak shelves";
  const view = render(
    <Media
      src="/shelves.svg"
      alt={alt}
      caption="Oak shelves / 1 of 3"
      aspectRatio="4 / 3"
      onRetry={() => ++retries}
    />,
  );
  const figure = view.getByRole("figure", { name: "Oak shelves / 1 of 3" });
  const image = view.getByRole("img", { name: alt });
  assert.equal(figure.getAttribute("data-span"), "Media");
  assert.equal(image.parentElement?.style.aspectRatio, "4 / 3");
  fireEvent.error(image);
  assert.equal(view.getByRole("alert").textContent, "Image unavailable");
  assert.equal(view.getByRole("figure"), figure);
  assert.equal(view.queryByRole("img"), null);
  const retry = view.getByRole("button", { name: "Retry" });
  const keyboard = user();
  await keyboard.tab();
  assert.equal(window.document.activeElement, retry);
  await keyboard.keyboard("{Enter}");
  assert.equal(retries, 1);
  assert.notEqual(view.getByRole("img", { name: alt }), image);
});

test("Media ignores a failed old source when given a new URL", async () => {
  const { Media } = await import("../src/design-system/records");
  const view = render(<Media src="/old.svg" alt="Old image" />);
  fireEvent.error(view.getByRole("img"));
  assert.ok(view.getByRole("alert"));
  view.rerender(<Media src="/new.svg" alt="New image" />);
  assert.equal(view.queryByRole("alert"), null);
  assert.equal(
    view.getByRole("img", { name: "New image" }).getAttribute("src"),
    "/new.svg",
  );
});

test("Media does not retry while disabled and exposes controlled loading", async () => {
  const { Media } = await import("../src/design-system/records");
  let calls = 0;
  const props = {
    alt: "Oak shelves",
    error: "Image unavailable",
    onRetry: () => ++calls,
  };
  const view = render(<Media {...props} disabled />);
  await user().click(view.getByRole("button", { name: "Retry" }));
  assert.equal(calls, 0);
  view.rerender(<Media {...props} loading />);
  assert.equal(view.getByRole("status").textContent, "Loading…");
  assert.equal(view.queryByRole("button", { name: "Retry" }), null);
});
test("Notification describes unread status, preserves destination and disables activation", async () => {
  const { Notification } = await import("../src/design-system/records");
  const props = {
    heading: "New offer",
    time: "5 min ago",
    avatar: "NH",
    unread: true,
    href: "#offer",
  };
  const view = render(<Notification {...props} />);
  const link = view.getByRole("link", { name: "New offer" });
  assert.equal(link.getAttribute("href"), "#offer");
  assert.match(view.getByText(/Unread/).textContent ?? "", /5 min ago/);
  assert.ok(link.getAttribute("aria-describedby"));
  view.rerender(<Notification {...props} disabled />);
  assert.equal(view.getByRole("link").hasAttribute("href"), false);
  view.rerender(<Notification {...props} loading />);
  assert.ok(view.getByRole("status"));
  assert.equal(view.queryByRole("link"), null);
});
