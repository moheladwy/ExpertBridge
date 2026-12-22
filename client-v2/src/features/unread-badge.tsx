"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/design-system/identity";
import { useAccess } from "./access";
import { useInbox } from "./inbox-state";
import type { Member } from "./member-gate";

/** Visible count caps at 99+; the accessible name always carries the exact number. */
export function unreadLabel(unread: number) {
  return {
    visible: unread > 99 ? "99+" : String(unread),
    name: unread === 0 ? "Notifications" : `Notifications, ${unread} unread`,
  };
}

function Bell({ member }: { member: Member }) {
  const path = usePathname();
  const { view } = useInbox(member);
  const label = unreadLabel(view.unread);
  return (
    <Link
      href="/notifications"
      className="ico eb-bell"
      aria-label={label.name}
      title={label.name}
      aria-current={path === "/notifications" ? "page" : undefined}
    >
      <Icon name="bell" />
      {view.unread > 0 && (
        <span className="eb-bell-count" aria-hidden="true">
          {label.visible}
        </span>
      )}
    </Link>
  );
}

/** Shell unread count for signed-in members, kept by the session across every route. */
export function UnreadBadge() {
  const access = useAccess();
  if (access.kind !== "ready") return null;
  return <Bell key={access.session.key} member={access} />;
}
