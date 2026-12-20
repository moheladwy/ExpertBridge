import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { trustedOrigin } from "@/contracts/origin";
import { entityId } from "@/contracts/entity";
import { projectProfile } from "@/contracts/profile";

/** Anonymous public profile read; the projection drops email and phone. */
export const publicProfile = cache(async (id: string) => {
  if (!entityId(id)) notFound();
  try {
    const res = await fetch(
      trustedOrigin(process.env.SERVER_API_URL) + "/api/profiles/" + id,
      {
        cache: "no-store",
        credentials: "omit",
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(6000),
      },
    );
    if (res.status === 404) notFound();
    if (res.status === 401 || res.status === 403)
      return { kind: "denied" } as const;
    if (res.status === 429) return { kind: "limited" } as const;
    if (!res.ok) return { kind: "offline" } as const;
    const profile = projectProfile(await res.json());
    if (profile.id !== id) return { kind: "invalid" } as const;
    return { kind: "ok", profile } as const;
  } catch (error) {
    if (error && typeof error === "object" && "digest" in error) throw error;
    return { kind: "offline" } as const;
  }
});
