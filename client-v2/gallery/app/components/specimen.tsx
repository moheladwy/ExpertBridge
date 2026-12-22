"use client";

import { useState } from "react";
import { flushSync } from "react-dom";
import {
  Button,
  Field,
  Dropdown,
  DialogPanel,
  Dialog,
  Toast,
} from "../../../src/design-system/controls";
import { NavLinks, Tabs } from "../../../src/design-system/navigation";
import {
  Card,
  List,
  Table,
  Media,
  Notification,
} from "../../../src/design-system/records";
const order = [
  { value: "desc", label: "Newest first" },
  { value: "asc", label: "Oldest first" },
];
const tabs = ["Posts", "People", "Jobs"].map((label) => ({
  id: label,
  label,
  panel: label + " selected",
}));
const posts = [
  { id: "P-1084", status: "Pending" },
  { id: "P-1085", status: "Resolved" },
];
const heading = "Build oak bookshelves";
export function Specimen({
  family,
  state,
  theme,
}: {
  family: string;
  state: string;
  theme: string;
}) {
  const props = {
    disabled: state === "Disabled",
    loading: state === "Loading",
  };
  const destructive = state === "Destructive";
  switch (family) {
    case "Button":
      return (
        <Button {...props} loadingLabel="Saving…">
          Save changes
        </Button>
      );
    case "Field":
      return (
        <Field
          {...props}
          label="Email address"
          error={
            state === "Invalid" ? "Enter a valid email address." : undefined
          }
          defaultValue={state === "Invalid" ? "" : "noor@example.com"}
        />
      );
    case "Dropdown":
      return (
        <Dropdown
          {...props}
          label="Sort by date"
          options={order}
          defaultValue="desc"
          expanded={state === "Expanded"}
        />
      );
    case "Navigation":
      return <NavLinks {...props} />;
    case "Tabs":
      return <Tabs {...props} items={tabs} label="Search" />;
    case "Card":
      return (
        <Card
          {...props}
          eyebrow="Maadi    /    Carpentry"
          heading={heading}
          meta="EGP 3,500    ·    3 applications"
        />
      );
    case "List":
      return (
        <List
          {...props}
          items={
            props.loading
              ? []
              : [
                  {
                    id: "NH",
                    heading: "Nour Hassan",
                    meta: "Carpenter · Maadi",
                    avatar: "NH",
                  },
                ]
          }
        />
      );
    case "Table":
      return (
        <Table
          {...props}
          caption="Posts"
          rows={props.loading ? [] : posts}
          rowKey={(p) => p.id}
          columns={[
            { id: "id", header: "Post", render: (p) => p.id },
            {
              id: "status",
              header: "Status",
              render: (p) => p.status,
              align: "end",
              tone: "accent",
            },
          ]}
        />
      );
    case "Media":
      return (
        <Media
          {...props}
          src={theme === "Dark" ? "/shelves-dark.svg" : "/shelves.svg"}
          alt="Three shelves in front elevation"
          caption={state === "Error" ? undefined : "Oak shelves    /    1 of 3"}
          error={state === "Error" ? "Image unavailable" : undefined}
          retryLabel="Retry upload"
          onRetry={() => {}}
        />
      );
    case "Notification":
      return (
        <Notification
          {...props}
          heading="Nour sent you an offer"
          unread={state === "Unread"}
          avatar="NH"
          time="5 min ago"
        />
      );
    case "Dialog":
      return (
        <DialogPanel
          {...props}
          destructive={destructive}
          title={destructive ? "Delete this post?" : "Publish your post?"}
          description={
            destructive
              ? "It will leave the community feed."
              : "Anyone in the community can reply."
          }
          confirmLabel={destructive ? "Delete post" : "Publish"}
        />
      );
    case "Toast":
      return (
        <Toast
          {...props}
          message="Changes saved"
          description="Profile updated."
        />
      );
    default:
      throw Error(`No fixture for ${family}`);
  }
}
export function Playground() {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState(0);
  const [invalid, setInvalid] = useState(false);
  return (
    <div className="sandbox">
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const valid = e.currentTarget.checkValidity();
          // Publish the description before focus moves so it is read once.
          flushSync(() => {
            setInvalid(!valid);
          });
          if (valid) setNotice((n) => n + 1);
          else e.currentTarget.querySelector("input")?.focus();
        }}
      >
        <Field
          label="Email address"
          type="email"
          required
          defaultValue="noor@example.com"
          error={invalid ? "Enter a valid email address." : undefined}
          onChange={() => {
            setInvalid(false);
          }}
        />
        <Button type="submit">Save changes</Button>
        <Toast
          message={notice ? "Changes saved" : null}
          description="Profile updated."
          announcementKey={notice}
        />
      </form>
      <div>
        <Dropdown label="Sort by date" options={order} defaultValue="desc" />
        <Tabs label="Search" items={tabs} />
        <Button
          variant="destructive"
          onClick={() => {
            setOpen(true);
          }}
        >
          Delete post
        </Button>
        <Dialog
          open={open}
          destructive
          title="Delete this post?"
          description="It will leave the community feed."
          onDismiss={() => {
            setOpen(false);
          }}
          onConfirm={() => {
            setOpen(false);
          }}
          confirmLabel="Delete post"
        />
      </div>
    </div>
  );
}
