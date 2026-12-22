import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { entityId } from "@/contracts/entity";
import { projectProfile } from "@/contracts/profile";
import { readResource } from "./upstream";
import { handedOff } from "./handoff";

/** Anonymous public profile read; the projection drops email and phone. */
export async function readPublicProfile(id: string) {
  const profile = await readResource({ kind: "profile", id }, (data) => {
    const p = projectProfile(data);
    if (p.id !== id) throw Error("Unexpected profile");
    return p;
  });
  if (profile.kind !== "ok") return profile;
  return { kind: "ok", profile: profile.value } as const;
}

export const publicProfile = cache(async (id: string) => {
  if (!entityId(id)) notFound();
  const model = await handedOff("profile", id, readPublicProfile);
  if (model.kind === "missing") notFound();
  return model;
});
