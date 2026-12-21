"use client";
import { usePathname } from "next/navigation";
import { Icon } from "@/design-system/identity";
import { Site } from "@/features/site";
import { unavailableCopy, unavailableKind } from "@/contracts/public-status";

/**
 * Route error view for public documents. The server already answered with a non-2xx status and
 * no document content; this only explains why and offers one manual retry of the same address.
 */
export function PublicUnavailable({
  error,
  noun,
}: {
  error: Error & { digest?: string };
  noun: "Post" | "Job" | "Profile";
}) {
  const path = usePathname();
  const kind = unavailableKind(error.digest) ?? "offline";
  return (
    <Site>
      <section className="stack card" aria-labelledby="unavailable">
        <Icon name="circle-alert" />
        <h1 id="unavailable">{noun} unavailable</h1>
        <p>{unavailableCopy[kind]}</p>
        <div className="actions">
          {/* A full document request re-runs the server visibility check. */}
          <a className="action" href={path}>
            Try again
          </a>
          <a className="btn outline" href="/home">
            Go to the community
          </a>
        </div>
      </section>
    </Site>
  );
}
