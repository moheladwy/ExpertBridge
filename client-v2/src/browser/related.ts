import {
  projectRelated,
  relatedPath,
  type RelatedItem,
  type RelatedKind,
} from "../contracts/related";
import { apiRequest, json, type Send } from "./api";
import type { Session } from "./session";

/** One discovery read: members get personalised lists, guests the anonymous ones. */
export async function loadRelated(
  session: Session | null,
  api: string,
  kind: RelatedKind,
  id?: string,
  send?: Send,
): Promise<RelatedItem[]> {
  const path = relatedPath(kind, id);
  if (!path) return [];
  return projectRelated(
    kind,
    await json(await apiRequest(session, api, "GET", path, { send })),
    id,
  );
}
