/**
 * Unsent work for one verified owner (Firebase UID) or the guest scope.
 *
 * - Sensitive drafts stay in memory by default (one store per mounted tree); persistence in
 *   localStorage is an explicit choice per editor.
 * - Records are versioned and expire after 24 hours. A record from another version, an expired
 *   record or a malformed one is removed on read and never returned.
 * - Keys are `eb2:draft:v<version>:<owner>:<name>`: v1 keys (for example `draft`) are never read,
 *   written or removed, and one owner never sees another's draft.
 * - Logout keeps persisted records for their owner until they expire; switching accounts clears
 *   the in-memory store (see AccessProvider).
 * - Every save reports where the draft went so the UI never claims a save that failed.
 */
export const draftVersion = 1;
export const draftTtl = 24 * 60 * 60 * 1000;
const prefix = "eb2:draft:";

export type DraftBackend = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
};
/** saved: in the chosen backend; memory: only in this tab; failed: nowhere. */
export type SaveResult = "saved" | "memory" | "failed";

export function memoryBackend(): DraftBackend & { clear(): void } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
    clear: () => {
      map.clear();
    },
  };
}

/** localStorage when the browser allows it (private modes and policies may throw). */
export function localBackend(): DraftBackend | null {
  try {
    const storage = globalThis.localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

export function draftKey(owner: string, name: string) {
  return `${prefix}v${draftVersion}:${owner}:${name}`;
}

type DraftRecord = { v: number; at: number; value: unknown };
function parse(raw: string | null): DraftRecord | null {
  if (!raw) return null;
  try {
    const record = JSON.parse(raw) as Partial<DraftRecord> | null;
    return record &&
      typeof record === "object" &&
      typeof record.v === "number" &&
      typeof record.at === "number" &&
      "value" in record
      ? (record as DraftRecord)
      : null;
  } catch {
    return null;
  }
}

export function draftStore<T>({
  owner,
  name,
  memory,
  persist = null,
  validate,
  now = Date.now,
  ttl = draftTtl,
}: {
  owner: string;
  name: string;
  /** The per-tree store; it also receives drafts that persistent storage refused. */
  memory: DraftBackend;
  /** Opt-in persistent backend; null keeps the draft in memory only. */
  persist?: DraftBackend | null;
  validate: (value: unknown) => value is T;
  now?: () => number;
  ttl?: number;
}) {
  const key = draftKey(owner, name);
  const backends = persist ? [persist, memory] : [memory];
  function drop(backend: DraftBackend) {
    try {
      backend.removeItem(key);
    } catch {
      // Unavailable storage holds nothing we can reach.
    }
  }
  return {
    key,
    read(): T | null {
      for (const backend of backends) {
        let raw: string | null;
        try {
          raw = backend.getItem(key);
        } catch {
          continue;
        }
        if (raw === null) continue;
        const record = parse(raw);
        if (
          record &&
          record.v === draftVersion &&
          now() - record.at < ttl &&
          record.at <= now() &&
          validate(record.value)
        )
          return record.value;
        drop(backend);
      }
      return null;
    },
    save(value: T): SaveResult {
      const raw = JSON.stringify({ v: draftVersion, at: now(), value });
      for (const [index, backend] of backends.entries()) {
        try {
          backend.setItem(key, raw);
          // A newer copy elsewhere must not be shadowed by an older one.
          for (const other of backends) if (other !== backend) drop(other);
          return index === 0 && persist ? "saved" : "memory";
        } catch {
          continue;
        }
      }
      return "failed";
    },
    /** Explicit discard and cleanup after a successful submit. */
    discard() {
      for (const backend of backends) drop(backend);
    },
  };
}

/**
 * An edit draft remembers the saved values it started from. Restoring it over the current
 * saved values keeps only what the owner actually changed, so a draft never silently reverts
 * (or shortens) a field the owner did not touch. `conflicts` lists fields that the owner changed
 * and that also changed on the server since the draft began.
 */
export type EditDraft<F> = { base: F; form: F };
export function rebase<F extends Record<string, string>>(
  draft: EditDraft<F>,
  current: F,
): { form: F; changed: boolean; conflicts: (keyof F)[] } {
  const form = { ...current };
  const conflicts: (keyof F)[] = [];
  let changed = false;
  for (const key of Object.keys(current) as (keyof F)[]) {
    if (draft.form[key] === draft.base[key]) continue;
    form[key] = draft.form[key];
    if (form[key] !== current[key]) changed = true;
    if (current[key] !== draft.base[key] && current[key] !== draft.form[key])
      conflicts.push(key);
  }
  return { form, changed, conflicts };
}
/** Validator for an edit draft whose values are all strings with the given field names. */
export function editDraftOf<F extends Record<string, string>>(
  fields: readonly (keyof F & string)[],
) {
  const formOf = (value: unknown): value is F =>
    Boolean(value) &&
    typeof value === "object" &&
    fields.every(
      (field) => typeof (value as Record<string, unknown>)[field] === "string",
    );
  return (value: unknown): value is EditDraft<F> =>
    Boolean(value) &&
    typeof value === "object" &&
    formOf((value as EditDraft<F>).base) &&
    formOf((value as EditDraft<F>).form);
}

/**
 * Unversioned drafts from client-v2 previews (`eb.draft.*`). They have no version, expiry or
 * base, so a value saved by an older build (for example a location shortened to 120
 * characters) could overwrite a saved field. They are never read; sweeping removes them.
 */
export const previewDraftPrefix = "eb.draft.";

/**
 * Remove expired, malformed and other-version v2 drafts for every owner, and unversioned
 * preview drafts; legacy (v1 client) keys are untouched.
 */
export function sweepDrafts(
  backend: DraftBackend | null,
  { now = Date.now, ttl = draftTtl } = {},
) {
  if (!backend) return 0;
  let removed = 0;
  try {
    const keys: string[] = [];
    const previews: string[] = [];
    for (let i = 0; i < backend.length; i++) {
      const key = backend.key(i);
      if (key?.startsWith(prefix)) keys.push(key);
      else if (key?.startsWith(previewDraftPrefix)) previews.push(key);
    }
    for (const key of previews) {
      backend.removeItem(key);
      removed++;
    }
    for (const key of keys) {
      const record = parse(backend.getItem(key));
      const current = key.startsWith(`${prefix}v${draftVersion}:`);
      if (
        !current ||
        !record ||
        record.v !== draftVersion ||
        now() - record.at >= ttl ||
        record.at > now()
      ) {
        backend.removeItem(key);
        removed++;
      }
    }
  } catch {
    // Storage became unavailable; nothing more to clean.
  }
  return removed;
}
