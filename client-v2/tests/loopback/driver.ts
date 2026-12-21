import { SessionOwner } from "../../src/browser/session";
import { messaging } from "../../src/browser/messaging";
import { openInbox } from "../../src/browser/inbox";
import { openChat } from "../../src/browser/chat";
import { upload } from "../../src/browser/storage";
import { mediaPolicy } from "../../src/contracts/media";
if (location.origin !== "http://127.0.0.1:3478")
  throw Error("Local test host only");
const owner = new SessionOwner();
const origin = location.origin;
const chatId = "1c16c943-c82b-4651-9e00-865ab46cc4dd";
let notes: string[] = [],
  messages: string[] = [],
  phase = "";
function begin(value: string) {
  return owner.begin({
    uid: "worker",
    email: "worker@example.invalid",
    emailVerified: true,
    getIdToken: async () => value,
  });
}
export function connect(value = "local-one") {
  const s = begin(value);
  // REST reads do not wait for the hub; `live` reports the push channel (#413 J7).
  const inbox = openInbox(s, origin, "worker");
  inbox.subscribe(() => {
    const view = inbox.getSnapshot();
    phase = view.live === "connecting" ? "joining" : view.live;
    notes = view.rows.map((n) => n.id);
  });
  openChat(
    s,
    origin,
    chatId,
    (view) => {
      messages = view.messages.map((m) => m.id);
    },
    messaging(origin),
  );
}
export function close() {
  owner.clear();
  phase = "";
  notes = [];
  messages = [];
}
export function rotate() {
  close();
  connect("local-two");
}
export const tick = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
export const joining = () => phase === "joining";
export const both = (id: string) => notes.includes(id) && messages.includes(id);
export const counts = () => [notes.length, messages.length];
export async function media(data: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 100;
  canvas.height = 100;
  const image = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(Error()))),
  );
  const video = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const s = begin("local-two");
  // The policy the attachment picker builds from the production settings the host signs with.
  const settings = mediaPolicy({
    origin,
    cacheControl: "public,max-age=31536000",
    maxSize: "157286400",
  });
  if (!settings.ok) throw Error("Invalid media settings");
  const target = { api: origin, ...settings.policy };
  const result = { width: 0, time: 0, rejected: [] as string[] };
  try {
    // A local limit sent as the signed value (the pre-fix 104857600) must fail the signature.
    for (const wrong of [
      { ...target, signedMaxSize: "104857600" },
      { ...target, cacheControl: "private, no-store" },
    ])
      await upload(
        s,
        wrong,
        new File([image], "square.png", { type: "image/png" }),
        s.signal,
      ).then(
        () => {
          throw Error("A mismatched signed value was accepted");
        },
        (e: Error) => result.rejected.push(e.message),
      );
    for (const file of [
      new File([image], "square.png", { type: "image/png" }),
      new File([video], "motion.webm", { type: "video/webm" }),
    ]) {
      const key = await upload(s, target, file, s.signal);
      const url = origin + "/eb413-media/" + key;
      try {
        const reply = await fetch(url, {
          credentials: "omit",
          redirect: "error",
        });
        if (!reply.ok) throw Error("Read failed");
        const src = URL.createObjectURL(
          new Blob([await reply.arrayBuffer()], { type: file.type }),
        );
        try {
          if (file.type === "image/png") {
            const img = new Image();
            img.src = src;
            await img.decode();
            result.width = img.naturalWidth;
          } else {
            const player = document.createElement("video");
            player.muted = true;
            player.src = src;
            await player.play();
            await new Promise<void>((resolve, reject) => {
              const timeout = setTimeout(
                () => reject(Error("Video stalled")),
                5000,
              );
              player.ontimeupdate = () => {
                if (player.currentTime > 0) {
                  clearTimeout(timeout);
                  resolve();
                }
              };
            });
            result.time = player.currentTime;
            player.pause();
          }
        } finally {
          URL.revokeObjectURL(src);
        }
      } finally {
        if (
          !(await (await fetch(url, { method: "DELETE" })).json()) ||
          (await fetch(url)).status !== 404
        )
          throw Error("Fixture cleanup failed");
      }
    }
  } finally {
    owner.clear();
  }
  return result;
}
