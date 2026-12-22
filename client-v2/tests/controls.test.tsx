import assert from "node:assert/strict";

import { afterEach, test } from "node:test";

import React from "react";

import { JSDOM } from "jsdom";

const { window } = new JSDOM(
  "<!doctype html><html lang='en'><body></body></html>",
  {
    url: "http://localhost/",
  },
);
Object.assign(globalThis, { window, document: window.document });

// The queries and keyboard driver must load after installing the test document.
async function testing() {
  const [
    { cleanup, fireEvent, render, screen, within },
    { default: userEvent },
  ] = await Promise.all([
    import("@testing-library/react"),
    import("@testing-library/user-event"),
  ]);
  return {
    cleanup,
    fireEvent,
    render,
    screen,
    within,
    user: userEvent.setup(),
  };
}
afterEach(async () => (await testing()).cleanup());

test("Button uses native button semantics and refuses disabled or loading activation", async () => {
  const { render, screen, user } = await testing();
  const { Button } = await import("../src/design-system/controls");
  let calls = 0;
  const activate = () => {
    calls++;
  };
  const { rerender } = render(<Button onClick={activate}>Save changes</Button>);
  const button = screen.getByRole("button", {
    name: "Save changes",
  }) as HTMLButtonElement;
  assert.equal(button.tagName, "BUTTON");
  assert.equal(button.type, "button");
  assert.equal(button.dataset.span, "Button");
  assert.equal(button.hasAttribute("aria-pressed"), false);
  await user.tab();
  await user.keyboard("{Enter}");
  assert.equal(calls, 1);

  rerender(
    <Button onClick={activate} disabled>
      Save changes
    </Button>,
  );
  await user.click(button);
  assert.equal(button.disabled, true);
  assert.equal(calls, 1);

  rerender(
    <Button onClick={activate} loading loadingLabel="Saving…">
      Save changes
    </Button>,
  );
  assert.equal(screen.getByRole("button", { name: "Saving…" }), button);
  assert.equal(button.getAttribute("aria-busy"), "true");
  await user.click(button);
  assert.equal(calls, 1);
});

test("Field associates its label, required state, and error without dropping existing descriptions", async () => {
  const { render, screen, user } = await testing();
  const { Field } = await import("../src/design-system/controls");
  const inputRef = React.createRef<HTMLInputElement>();
  const { rerender } = render(
    <>
      <p id="email-hint">Use a work address.</p>
      <Field
        ref={inputRef}
        label="Email address"
        type="email"
        name="email"
        required
        error="Enter a valid email address."
        aria-describedby="email-hint"
      />
    </>,
  );
  const input = screen.getByRole("textbox", {
    name: /Email address/,
  }) as HTMLInputElement;
  assert.equal(inputRef.current, input);
  assert.equal(
    input.closest("[data-span]")?.getAttribute("data-span"),
    "Field",
  );
  assert.equal(input.required, true);
  assert.equal(input.getAttribute("aria-invalid"), "true");
  const descriptions = input
    .getAttribute("aria-describedby")
    ?.split(" ")
    .map((id) => document.getElementById(id)?.textContent);
  assert.deepEqual(descriptions, [
    "Use a work address.",
    "Enter a valid email address.",
  ]);
  // Moving focus reads the description; a live region would speak the same error twice.
  assert.equal(
    !!screen.getByText("Enter a valid email address.").closest("[aria-live]"),
    false,
  );
  await user.click(screen.getByText("Email address"));
  assert.equal(document.activeElement, input);
  await user.type(input, "noor@example.com");

  rerender(
    <>
      <p id="email-hint">Use a work address.</p>
      <Field
        ref={inputRef}
        label="Email address"
        type="email"
        name="email"
        required
        aria-describedby="email-hint"
        loading
      />
    </>,
  );
  assert.equal(input.value, "noor@example.com");
  assert.equal(input.disabled, true);
  assert.equal(input.getAttribute("aria-busy"), "true");
  assert.equal(input.getAttribute("aria-describedby"), "email-hint");
  assert.equal(input.hasAttribute("aria-invalid"), false);
});

const options = [
  { value: "new", label: "Newest first" },
  { value: "unavailable", label: "Unavailable", disabled: true },
  { value: "old", label: "Oldest first" },
];

test("Dropdown keeps DOM focus on the combobox and commits one enabled choice", async () => {
  const { render, screen, user } = await testing();
  const { Dropdown } = await import("../src/design-system/controls");
  const selections: string[] = [];
  render(
    <>
      <Dropdown
        label="Sort by date"
        options={options}
        defaultValue="new"
        onChange={(value) => selections.push(value)}
      />
      <button>Next</button>
    </>,
  );
  const trigger = screen.getByRole("combobox", { name: "Sort by date" });
  assert.equal(
    trigger.closest("[data-span]")?.getAttribute("data-span"),
    "Dropdown",
  );
  await user.tab();
  await user.keyboard("{Enter}");
  const listbox = screen.getByRole("listbox", { name: "Sort by date" });
  assert.equal(trigger.getAttribute("aria-controls"), listbox.id);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  await user.keyboard("{ArrowDown}");
  const oldest = screen.getByRole("option", { name: "Oldest first" });
  assert.equal(trigger.getAttribute("aria-activedescendant"), oldest.id);
  assert.equal(document.activeElement, trigger);
  assert.equal(
    screen
      .getByRole("option", { name: "Unavailable" })
      .getAttribute("aria-disabled"),
    "true",
  );
  await user.keyboard("{Escape}");
  assert.equal(screen.queryByRole("listbox"), null);
  assert.equal(document.activeElement, trigger);
  assert.deepEqual(selections, []);
  await user.keyboard("{Enter}o{Enter}");
  assert.deepEqual(selections, ["old"]);
  assert.match(trigger.textContent ?? "", /Oldest first/);
  await user.keyboard("{Enter}{Home}{Tab}");
  assert.deepEqual(selections, ["old", "new"]);
  assert.equal(
    document.activeElement,
    screen.getByRole("button", { name: "Next" }),
  );
});

test("Dropdown accepts a controlled expanded fixture and rejects clicks while busy or disabled", async () => {
  const { render, screen, user } = await testing();
  const { Dropdown } = await import("../src/design-system/controls");
  const selections: string[] = [];
  const requests: boolean[] = [];
  const props = {
    label: "Sort by date",
    options,
    value: "new",
    onChange: (value: string) => selections.push(value),
    onExpandedChange: (open: boolean) => requests.push(open),
  };
  const { rerender } = render(<Dropdown {...props} expanded />);
  const trigger = screen.getByRole("combobox", {
    name: "Sort by date",
  }) as HTMLButtonElement;
  assert.notEqual(document.activeElement, trigger);
  await user.click(screen.getByRole("option", { name: "Unavailable" }));
  assert.deepEqual(selections, []);
  await user.click(screen.getByRole("option", { name: "Oldest first" }));
  assert.deepEqual(selections, ["old"]);
  assert.deepEqual(requests, [false]);
  assert.ok(
    screen.getByRole("option", { name: "Newest first", selected: true }),
  );
  rerender(<Dropdown {...props} expanded loading />);
  assert.equal(trigger.disabled, true);
  assert.equal(trigger.getAttribute("aria-busy"), "true");
  assert.equal(screen.queryByRole("listbox"), null);
  rerender(<Dropdown {...props} disabled />);
  await user.click(trigger);
  assert.deepEqual(requests, [false]);
});

// jsdom does not implement dialog top-layer APIs or dispatch cancel on Escape.
// This shim only reflects the open attribute; the component still owns focus and dismissal.
if (!window.HTMLDialogElement.prototype.showModal) {
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
    close(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
}

test("Dialog opens natively, focuses Cancel, and restores the opener on Escape", async () => {
  const { render, screen, within, fireEvent, user } = await testing();
  const { Dialog } = await import("../src/design-system/controls");
  let dismissed = 0;
  function Harness() {
    const [open, setOpen] = React.useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Open dialog</button>
        <Dialog
          open={open}
          title="Delete this post?"
          description="It will leave the community feed."
          destructive
          confirmLabel="Delete post"
          onDismiss={() => {
            dismissed++;
            setOpen(false);
          }}
        />
      </>
    );
  }
  render(
    <React.StrictMode>
      <Harness />
    </React.StrictMode>,
  );
  const opener = screen.getByRole("button", { name: "Open dialog" });
  await user.tab();
  await user.keyboard("{Enter}");
  const dialog = screen.getByRole("dialog", {
    name: "Delete this post?",
    description: "It will leave the community feed.",
  }) as HTMLDialogElement;
  assert.equal(dialog.tagName, "DIALOG");
  assert.equal(dialog.open, true);
  assert.equal(dialog.dataset.span, "Dialog");
  assert.equal(dialog.dataset.destructive, "true");
  assert.equal(
    document.activeElement,
    within(dialog).getByRole("button", { name: "Cancel" }),
  );
  const cancel = new window.Event("cancel", { cancelable: true });
  fireEvent(dialog, cancel);
  assert.equal(cancel.defaultPrevented, true);
  assert.equal(dismissed, 1);
  assert.equal(dialog.open, false);
  assert.equal(document.activeElement, opener);
  await user.keyboard("{Enter}");
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  assert.equal(dismissed, 2);
  assert.equal(document.activeElement, opener);
});

test("DialogPanel renders inline and disables confirmation while loading or disabled", async () => {
  const { render, screen, user } = await testing();
  const { DialogPanel } = await import("../src/design-system/controls");
  let confirms = 0;
  let dismisses = 0;
  const props = {
    title: "Publish your post?",
    description: "Anyone in the community can reply.",
    confirmLabel: "Publish",
    onConfirm: () => {
      confirms++;
    },
    onDismiss: () => {
      dismisses++;
    },
  };
  const { rerender } = render(<DialogPanel {...props} />);
  assert.equal(screen.queryByRole("dialog"), null);
  assert.equal(document.activeElement, document.body);
  const confirm = screen.getByRole("button", { name: "Publish" });
  await user.click(confirm);
  assert.equal(confirms, 1);
  rerender(<DialogPanel {...props} loading />);
  assert.equal(confirm.getAttribute("aria-busy"), "true");
  await user.click(confirm);
  rerender(<DialogPanel {...props} disabled />);
  await user.click(confirm);
  assert.equal(confirms, 1);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  assert.equal(dismisses, 1);
});

test("Toast uses a persistent polite live region and announces identical events twice", async () => {
  const { render, screen, user } = await testing();
  const { waitFor } = await import("@testing-library/react");
  const { Toast } = await import("../src/design-system/controls");
  let dismissed = 0;
  const onDismiss = () => {
    dismissed++;
  };
  const { rerender } = render(<Toast message={null} onDismiss={onDismiss} />);
  const region = screen.getByRole("status");
  assert.equal(region.textContent, "");
  const props = {
    message: "Changes saved",
    description: "Profile updated.",
    onDismiss,
  };
  rerender(<Toast {...props} announcementKey={1} />);
  await waitFor(() =>
    assert.equal(region.textContent, "Changes saved Profile updated."),
  );
  const firstAnnouncement = region.firstChild;
  rerender(<Toast {...props} announcementKey={2} />);
  assert.equal(screen.getByRole("status"), region);
  assert.equal(region.textContent, "");
  await waitFor(() =>
    assert.equal(region.textContent, "Changes saved Profile updated."),
  );
  assert.notEqual(region.firstChild, firstAnnouncement);
  const close = screen.getByRole("button", { name: "Dismiss" });
  assert.equal(
    close.closest("[data-span]")?.getAttribute("data-span"),
    "Toast",
  );
  await user.click(close);
  assert.equal(dismissed, 1);
  assert.equal(screen.queryByRole("button", { name: "Dismiss" }), null);
  assert.equal(region.textContent, "");
  rerender(<Toast message={null} />);
  rerender(<Toast {...props} announcementKey={2} />);
  await waitFor(() =>
    assert.equal(region.textContent, "Changes saved Profile updated."),
  );
});

test("Toast only uses assertive announcements when urgent and blocks busy dismissal", async () => {
  const { render, screen, user } = await testing();
  const { waitFor } = await import("@testing-library/react");
  const { Toast } = await import("../src/design-system/controls");
  let dismissed = 0;
  const onDismiss = () => {
    dismissed++;
  };
  const props = {
    message: "Update failed",
    severity: "error" as const,
    onDismiss,
  };
  const { rerender } = render(<Toast {...props} />);
  const status = screen.getByRole("status");
  const alert = screen.getByRole("alert");
  await waitFor(() => assert.equal(status.textContent, "Update failed"));
  assert.equal(alert.textContent, "");
  rerender(<Toast {...props} urgent loading />);
  await waitFor(() => assert.equal(status.textContent, "Loading…"));
  await user.click(screen.getByRole("button", { name: "Dismiss" }));
  assert.equal(dismissed, 0);
  rerender(<Toast {...props} urgent />);
  await waitFor(() => assert.equal(alert.textContent, "Update failed"));
  assert.equal(status.textContent, "");
});
