import { entityId } from "../contracts/entity";
import { apiRequest, ApiFailure, json, type Send } from "./api";
import type { Session } from "./session";

export async function markRead(
  session: Session,
  api: string,
  id: string,
  send?: Send,
) {
  if (!entityId(id)) throw new ApiFailure("missing");
  const res = await apiRequest(
    session,
    api,
    "PATCH",
    `/api/notifications/${encodeURIComponent(id)}/read`,
    { send },
  );
  if (!res.ok && res.status !== 404) await json(res);
}
export async function markAllRead(session: Session, api: string, send?: Send) {
  const res = await apiRequest(session, api, "PATCH", "/api/notifications", {
    send,
  });
  if (!res.ok) await json(res);
}
