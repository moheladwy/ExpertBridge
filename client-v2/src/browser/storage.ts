import { entityId } from "../contracts/entity";
import { trustedOrigin } from "../contracts/origin";
import type { Transport } from "./project-store";
import type { Session } from "./session";
const formats = new Map([
  ["image/png", ["png"]],
  ["image/jpeg", ["jpeg", "jpg"]],
  ["image/webp", ["webp"]],
  ["video/mp4", ["mp4"]],
  ["video/webm", ["webm"]],
]);
export async function upload(
  session: Session,
  origins: { api: string; storage: string; cacheControl?: string },
  file: File,
  cancel: AbortSignal,
  send: Transport = fetch,
) {
  const api = trustedOrigin(origins.api);
  const storage = trustedOrigin(origins.storage);
  const suffix = file.name.split(".").pop()?.toLowerCase();
  if (
    !session.emailVerified ||
    !suffix ||
    !file.name.includes(".") ||
    !formats.get(file.type)?.includes(suffix) ||
    /[\\/<>:"|?*]/.test(file.name) ||
    !file.size ||
    file.size > 100 * 1024 * 1024
  )
    throw Error("Unsupported file");
  const signal = AbortSignal.any([
    session.signal,
    cancel,
    AbortSignal.timeout(120000),
  ]);
  const options: RequestInit = {
    signal,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    cache: "no-store",
  };
  signal.throwIfAborted();
  const token = await session.token();
  signal.throwIfAborted();
  const res = await send(
    new Request(api + "/api/media/generate-urls", {
      ...options,
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        files: [
          {
            contentType: file.type,
            type: file.type.split("/")[0],
            name: file.name,
            size: file.size,
            extension: "." + suffix,
          },
        ],
      }),
    }),
  );
  signal.throwIfAborted();
  if (!res.ok) throw Error("Could not prepare upload");
  const result = await res.json();
  signal.throwIfAborted();
  if (
    !Array.isArray(result) ||
    result.length !== 1 ||
    !entityId(result[0]?.key) ||
    typeof result[0]?.url !== "string"
  )
    throw Error("Invalid upload response");
  const { key, url } = result[0];
  const target = URL.parse(url);
  if (
    !target ||
    target.origin !== storage ||
    target.username ||
    target.password ||
    target.hash ||
    !target.pathname.endsWith("/" + key)
  )
    throw Error("Unexpected storage target");
  const headers = new Headers({ "Content-Type": file.type });
  if (origins.cacheControl) headers.set("Cache-Control", origins.cacheControl);
  const put = await send(
    new Request(target, { ...options, method: "PUT", body: file, headers }),
  );
  signal.throwIfAborted();
  if (!put.ok) throw Error("Storage did not confirm the upload");
  return key as string;
}
