// J6: the search dialog's recent searches follow identity re-checks (CI flake on 7ebd2e61).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, test } from "node:test";
import * as React from "react";
import { act, cleanup, render } from "@testing-library/react";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html?: string,
    options?: { url: string },
  ) => { window: Window & typeof globalThis };
};
const { window } = new JSDOM("<!doctype html><body></body>", {
  url: "https://expertbridge.example/home",
});
Object.assign(globalThis, {
  window,
  document: window.document,
  KeyboardEvent: window.KeyboardEvent,
  // The shortcut handler checks the event target's element type.
  Element: window.Element,
  // next/link prefetching (not exercised here) expects these browser globals.
  self: window,
  IntersectionObserver: window.IntersectionObserver,
  requestIdleCallback: (cb: () => void) => setTimeout(cb, 0),
  cancelIdleCallback: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
});
// jsdom has no modal dialogs: model showModal/close on the open attribute.
const proto = window.HTMLDialogElement.prototype as HTMLDialogElement & {
  showModal(): void;
};
proto.showModal = function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
proto.close = function (this: HTMLDialogElement) {
  this.removeAttribute("open");
  this.dispatchEvent(new window.Event("close"));
};
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});
after(() => window.close());

async function harness() {
  const { AppRouterContext } =
    await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { SearchLauncher } =
    await import("../src/features/search/search-dialog");
  const router = {
    push: () => undefined,
    replace: () => undefined,
    refresh: () => undefined,
    prefetch: () => undefined,
    back: () => undefined,
    forward: () => undefined,
  };
  function View({ owner }: { owner: string | null }) {
    return (
      <AppRouterContext.Provider value={router as never}>
        <SearchLauncher owner={owner} member={false} />
      </AppRouterContext.Provider>
    );
  }
  return View;
}
const openWithShortcut = () =>
  act(async () => {
    window.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "k", ctrlKey: true }),
    );
  });
const recentRegion = () =>
  document.querySelector('section[aria-label="Recent searches"]');

test("J6: a dialog opened during an identity re-check shows the same owner's recents once known", async () => {
  const { saveRecent, pageStore } =
    await import("../src/browser/recent-searches");
  saveRecent(pageStore(), "guest", { term: "teak", kind: "p" });
  const View = await harness();
  const { rerender } = render(<View owner="guest" />);
  // Back or a tab switch re-checks identity: the owner is briefly unknown.
  rerender(<View owner={null} />);
  await openWithShortcut();
  assert.equal(
    recentRegion(),
    null,
    "nothing is read while identity is unknown",
  );
  rerender(<View owner="guest" />);
  assert.ok(
    recentRegion(),
    "the guest's recents appear once identity is known",
  );
  assert.match(recentRegion()!.textContent ?? "", /teak/);
});

test("J6: another person's history never appears after a change of owner", async () => {
  const { saveRecent, pageStore } =
    await import("../src/browser/recent-searches");
  saveRecent(pageStore(), "member:a", { term: "member only", kind: "p" });
  saveRecent(pageStore(), "guest", { term: "teak", kind: "p" });
  const View = await harness();
  const { rerender } = render(<View owner="member:a" />);
  await openWithShortcut();
  assert.match(recentRegion()?.textContent ?? "", /member only/);
  rerender(<View owner={null} />);
  rerender(<View owner="guest" />);
  assert.doesNotMatch(document.body.textContent ?? "", /member only/);
});
