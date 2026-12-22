import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { after, afterEach, test } from "node:test";
import * as React from "react";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import postcss from "postcss";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new () => { window: Window & typeof globalThis };
};
const { window } = new JSDOM();
const { document } = window;
Object.assign(globalThis, { window, document });

afterEach(cleanup);
after(() => window.close());

test("NavLinks renders the three-link fixture with exactly one current page", async () => {
  const { NavLinks } = await import("../src/design-system/navigation");
  const view = render(<NavLinks currentPath="#projects" />);
  const nav = view.getByRole("navigation");
  const links = within(nav).getAllByRole("link");

  assert.equal(nav.dataset.span, "Navigation");
  assert.deepEqual(
    links.map((link) => link.textContent),
    ["Home", "Projects", "Menu"],
  );
  assert.equal(links[1].getAttribute("href"), "#projects");
  assert.deepEqual(
    links.filter((link) => link.hasAttribute("aria-current")),
    [links[1]],
  );
  assert.equal(links[1].getAttribute("aria-current"), "page");
});

test("NavLinks keeps unavailable destinations out of the tab order", async () => {
  const { NavLinks } = await import("../src/design-system/navigation");
  const user = userEvent.setup({ document });
  const view = render(
    <NavLinks
      items={[
        { href: "#off", label: "Off", disabled: true },
        { href: "#ready", label: "Ready" },
      ]}
    />,
  );

  const disabled = view.getByRole("link", { name: "Off" });
  assert.equal(disabled.getAttribute("aria-disabled"), "true");
  assert.equal(disabled.hasAttribute("href"), false);
  await user.tab();
  assert.equal(
    document.activeElement,
    view.getByRole("link", { name: "Ready" }),
  );

  view.rerender(<NavLinks disabled />);
  assert.ok(
    view.getAllByRole("link").every((link) => !link.hasAttribute("href")),
  );
});

test("NavLinks announces loading outside its busy list and blocks activation", async () => {
  const { NavLinks } = await import("../src/design-system/navigation");
  const view = render(<NavLinks loading />);

  assert.equal(
    view.getByRole("list", { busy: true }).getAttribute("aria-busy"),
    "true",
  );
  assert.equal(view.getByRole("status").textContent, "Loading…");
  assert.equal(view.getByRole("status").closest('[aria-busy="true"]'), null);
  assert.ok(
    view.getAllByRole("link").every((link) => !link.hasAttribute("href")),
  );
});

test("the compact strip has 56px Span geometry, 44px targets and a 64×3px current mark", async () => {
  const css = postcss.parse(
    await readFile(
      new URL("../src/design-system/navigation.css", import.meta.url),
      "utf8",
    ),
  );
  const declaration = (selector: string, property: string) => {
    let value: string | undefined;
    css.walkRules((rule) => {
      if (rule.selectors.includes(selector))
        rule.walkDecls(property, (entry) => {
          value = entry.value;
        });
    });
    return value;
  };

  assert.equal(
    declaration(".span-nav-strip", "min-block-size"),
    "calc(var(--space-48) + var(--space-8))",
  );
  assert.equal(
    declaration(".span-nav-control", "min-block-size"),
    "var(--space-44)",
  );
  assert.equal(
    declaration(".span-nav-control", "min-inline-size"),
    "var(--space-44)",
  );
  assert.equal(
    declaration(
      '.span-nav-sample-control[aria-current="page"]::after',
      "block-size",
    ),
    "var(--space-3)",
  );
  assert.match(
    declaration(
      '.span-nav-sample-control[aria-current="page"]::after',
      "inline-size",
    ) ?? "",
    /--space-64/,
  );
});

const tabItems = [
  { id: "posts", label: "Posts", panel: "Post results" },
  { id: "people", label: "People", panel: "People results", disabled: true },
  { id: "jobs", label: "Jobs", panel: "Job results" },
];

test("Tabs roves across enabled tabs and activates a linked panel with Enter or Space", async () => {
  const { Tabs } = await import("../src/design-system/navigation");
  const user = userEvent.setup({ document });
  const view = render(<Tabs label="Search results" items={tabItems} />);
  const tabs = view.getByRole("tablist", { name: "Search results" });
  const posts = within(tabs).getByRole("tab", { name: "Posts" });
  const jobs = within(tabs).getByRole("tab", { name: "Jobs" });

  assert.equal(tabs.closest("[data-span]")?.getAttribute("data-span"), "Tabs");
  assert.equal(
    view.getByRole("tabpanel", { name: "Posts" }).id,
    posts.getAttribute("aria-controls"),
  );
  await user.tab();
  assert.equal(document.activeElement, posts);
  await user.keyboard("{ArrowRight}");
  assert.equal(document.activeElement, jobs);
  assert.equal(jobs.tabIndex, 0);
  assert.equal(posts.tabIndex, -1);
  assert.equal(posts.getAttribute("aria-selected"), "true");
  await user.keyboard("{ArrowRight}");
  assert.equal(document.activeElement, posts);
  await user.keyboard("{End}{Enter}");
  assert.equal(jobs.getAttribute("aria-selected"), "true");
  assert.equal(view.queryByRole("tabpanel", { name: "Posts" }), null);
  assert.equal(
    view
      .getByRole("tabpanel", { name: "Jobs" })
      .getAttribute("aria-labelledby"),
    jobs.id,
  );
  await user.tab();
  assert.equal(
    document.activeElement,
    view.getByRole("tabpanel", { name: "Jobs" }),
  );
  await user.tab({ shift: true });
  assert.equal(document.activeElement, jobs);
  await user.keyboard("{Home} ");
  assert.equal(posts.getAttribute("aria-selected"), "true");
});

test("Tabs supports controlled selection and blocks disabled and loading interactions", async () => {
  const { Tabs } = await import("../src/design-system/navigation");
  const user = userEvent.setup({ document });
  const changes: string[] = [];
  const onValueChange = (id: string) => changes.push(id);
  const view = render(
    <Tabs
      label="Search results"
      items={tabItems}
      value="jobs"
      onValueChange={onValueChange}
    />,
  );

  await user.click(view.getByRole("tab", { name: "People" }));
  assert.deepEqual(changes, []);
  await user.click(view.getByRole("tab", { name: "Posts" }));
  assert.deepEqual(changes, ["posts"]);
  assert.ok(view.getByRole("tabpanel", { name: "Jobs" }));
  view.rerender(
    <Tabs
      label="Search results"
      items={tabItems}
      value="posts"
      onValueChange={onValueChange}
      loading
    />,
  );
  assert.equal(
    view.getByRole("tablist", { busy: true }).getAttribute("aria-busy"),
    "true",
  );
  assert.equal(view.getByRole("status").textContent, "Loading…");
  assert.ok(view.getByRole("tabpanel", { name: "Posts" }));
  await user.click(view.getByRole("tab", { name: "Jobs" }));
  view.rerender(
    <Tabs
      label="Search results"
      items={tabItems}
      value="posts"
      onValueChange={onValueChange}
      disabled
    />,
  );
  await user.click(view.getByRole("tab", { name: "Jobs" }));
  assert.deepEqual(changes, ["posts"]);
  assert.ok(view.getAllByRole("tab").every((tab) => tab.tabIndex === -1));
});
test("Navigation provides a skip link, current page and an accessible phone menu", async () => {
  const { Navigation } = await import("../src/design-system/navigation");
  const view = render(
    <Navigation
      items={[
        { label: "Home", href: "#home" },
        { label: "Projects", href: "#projects" },
      ]}
      currentPath="#home"
    >
      <h1>Library</h1>
    </Navigation>,
  );
  assert.equal(
    view.getByRole("link", { name: "Skip to content" }).getAttribute("href"),
    "#" + view.getByRole("main").id,
  );
  assert.ok(
    view
      .getAllByRole("link", { name: "Home" })
      .every((link) => link.getAttribute("aria-current") === "page"),
  );
  const trigger = view.getByRole("button", { name: "Menu" });
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(
    document.getElementById(trigger.getAttribute("aria-controls")!)?.tagName,
    "DIALOG",
  );
});
