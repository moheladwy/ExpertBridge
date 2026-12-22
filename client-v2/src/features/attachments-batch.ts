import { fileProblem, maxAttachments, uploadType } from "@/contracts/media";
import type { UploadPhase } from "@/browser/storage";

export type AttachmentState =
  "preparing" | "sending" | "ready" | "failed" | "waiting";

export type AttachmentRow = {
  id: number;
  name: string;
  type: string;
  size: number;
  preview: string | null;
  state: AttachmentState;
  key: string | null;
};

/** Presign and PUT one file; resolves with the storage key. */
export type Uploader = (
  file: File,
  signal: AbortSignal,
  phase: (now: UploadPhase) => void,
) => Promise<string>;

type Row = AttachmentRow & { file: File; control: AbortController | null };

/**
 * A row worth keeping across a remount of its composer (a route retry): the file, and the
 * storage key when its upload finished. Anything unfinished comes back as failed and retryable,
 * never as a request that silently restarts.
 */
export type KeptAttachment = {
  file: File;
  name: string;
  type: string;
  size: number;
  key: string | null;
};

/** Why a composer with these rows cannot be submitted yet, or null. */
export function blockedBy(rows: readonly AttachmentRow[]): string | null {
  const failed = rows.filter((r) => r.state === "failed").length;
  if (failed)
    return `${failed} ${failed === 1 ? "attachment" : "attachments"} failed to upload. Retry or remove ${failed === 1 ? "it" : "them"} first.`;
  if (rows.some((r) => r.state !== "ready"))
    return "Wait for attachments to finish uploading.";
  return null;
}

/**
 * One composer's attachments. A selection is validated and reserved as a whole before any
 * request; each row uploads independently, can be removed (cancelling its request) or retried,
 * and `media()` refuses to return anything while a row is unfinished or failed, so a create
 * request never carries a silent subset.
 */
export class AttachmentBatch {
  #rows: Row[] = [];
  #next = 1;
  #closed = false;

  constructor(
    private readonly uploader: Uploader,
    private readonly limit: number,
    private readonly changed: (rows: AttachmentRow[]) => void,
    private readonly preview: (file: File) => string | null = () => null,
    private readonly release: (url: string) => void = () => {},
  ) {}

  rows(): AttachmentRow[] {
    return this.#rows.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      size: row.size,
      preview: row.preview,
      state: row.state,
      key: row.key,
    }));
  }

  /** Reserve the whole selection or none of it; returns a reason when it was refused. */
  add(files: File[]): string | null {
    if (this.#closed || files.length === 0) return null;
    const room = maxAttachments - this.#rows.length;
    if (files.length > room)
      return room === 0
        ? `You already have ${maxAttachments} attachments. Remove one to add another.`
        : `You can add ${room} more ${room === 1 ? "file" : "files"} (${maxAttachments} in total). Nothing was added.`;
    const refused = files.flatMap((file) => {
      const problem = fileProblem(file, this.limit);
      return problem ? [`${file.name}: ${problem}`] : [];
    });
    if (refused.length) return `Nothing was added. ${refused.join("; ")}.`;
    const added = files.map((file): Row => ({
      id: this.#next++,
      name: file.name,
      type: uploadType(file) as string,
      size: file.size,
      preview: this.preview(file),
      state: "waiting",
      key: null,
      file,
      control: null,
    }));
    this.#rows = [...this.#rows, ...added];
    this.#emit();
    for (const row of added) this.#start(row);
    return null;
  }

  remove(id: number) {
    const row = this.#rows.find((r) => r.id === id);
    if (!row) return;
    row.control?.abort();
    if (row.preview) this.release(row.preview);
    this.#rows = this.#rows.filter((r) => r !== row);
    this.#emit();
  }

  retry(id: number) {
    const row = this.#rows.find((r) => r.id === id);
    if (!row || row.state !== "failed" || this.#closed) return;
    this.#start(row);
  }

  /** Abort every request and drop every row (submitted, discarded or a new owner). */
  clear() {
    for (const row of this.#rows) {
      row.control?.abort();
      if (row.preview) this.release(row.preview);
    }
    this.#rows = [];
    this.#emit();
  }

  /** Detach (unmount or owner change): abort everything; no later completion changes state. */
  close() {
    this.clear();
    this.#closed = true;
  }

  /** Attach again after `close()` with no rows (a remounted composer). */
  open() {
    this.#closed = false;
  }

  /** Every row as it can be kept across a remount (see `KeptAttachment`). */
  stash(): KeptAttachment[] {
    return this.#rows.map((row) => ({
      file: row.file,
      name: row.name,
      type: row.type,
      size: row.size,
      key: row.state === "ready" ? row.key : null,
    }));
  }

  /**
   * Bring kept rows back after `open()`: uploaded ones stay ready with their keys, the others
   * are failed and wait for an explicit retry or removal. Nothing is uploaded by restoring.
   */
  restore(kept: readonly KeptAttachment[]) {
    if (this.#closed || !kept.length) return;
    const room = Math.max(0, maxAttachments - this.#rows.length);
    const restored = kept.slice(0, room).map((item): Row => ({
      id: this.#next++,
      name: item.name,
      type: item.type,
      size: item.size,
      preview: this.preview(item.file),
      state: item.key ? "ready" : "failed",
      key: item.key,
      file: item.file,
      control: null,
    }));
    this.#rows = [...this.#rows, ...restored];
    this.#emit();
  }

  /** Why the composer cannot be submitted yet, or null. */
  blocked(): string | null {
    return blockedBy(this.#rows);
  }

  /** Every attachment, in order, or an error: never a subset. */
  media(): { key: string; type: string }[] {
    const reason = this.blocked();
    if (reason) throw Error(reason);
    return this.#rows.map((r) => ({ key: r.key as string, type: r.type }));
  }

  #start(row: Row) {
    const control = new AbortController();
    row.control = control;
    row.state = "preparing";
    row.key = null;
    this.#emit();
    const current = () =>
      !control.signal.aborted && this.#rows.includes(row) && !this.#closed;
    this.uploader(row.file, control.signal, (now) => {
      if (!current()) return;
      row.state = now;
      this.#emit();
    }).then(
      (key) => {
        if (!current()) return;
        row.state = "ready";
        row.key = key;
        row.control = null;
        this.#emit();
      },
      () => {
        if (!current()) return;
        row.state = "failed";
        row.control = null;
        this.#emit();
      },
    );
  }

  #emit() {
    if (!this.#closed) this.changed(this.rows());
  }
}
