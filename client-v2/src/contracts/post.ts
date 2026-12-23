import { entityId } from "./entity";

/** Browser-safe projection of the API's PostResponse. Unknown fields never reach the UI. */
export type FeedPost = {
  id: string;
  title: string;
  content: string;
  author: {
    name: string;
    initials: string;
    profileId: string | null;
    /** Public handle (username), shown as @handle; null when absent or unsafe. */
    handle: string | null;
    jobTitle: string;
  };
  createdAt: string | null;
  /** Set only when the post changed after it was published (legacy "(edited)"). */
  editedAt: string | null;
  upvotes: number;
  downvotes: number;
  replies: number;
  vote: "up" | "down" | null;
  tags: string[];
  media: { url: string; type: string; name: string }[];
};
export type FeedPage = {
  posts: FeedPost[];
  next: {
    after: number | null;
    lastIdCursor: string | null;
    embedding: string | null;
  } | null;
};
export type FeedOrder = "Recommended" | "Recent" | "Most upvoted" | "Trending";
export const feedOrders: FeedOrder[] = [
  "Recommended",
  "Recent",
  "Most upvoted",
  "Trending",
];

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Invalid item");
  return value as Record<string, unknown>;
}
function text(value: unknown, max = 5000) {
  if (typeof value !== "string") throw Error("Invalid text");
  return value.trim().slice(0, max);
}
function optional(value: unknown, max = 200) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function count(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw Error("Invalid count");
  return value;
}
/** Only https media and the local staging media host are rendered. */
function safeUrl(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (
      url.protocol === "https:" ||
      (url.protocol === "http:" && url.hostname === "localhost")
    )
      return url.href;
  } catch {}
  return null;
}

export type Media = { url: string; type: string; name: string };
/** Shared by posts, comments and job postings: safe image/video URLs only. */
export function projectMedia(list: unknown): Media[] {
  return (Array.isArray(list) ? list : [])
    .flatMap((m) => {
      try {
        const r = record(m);
        const url = safeUrl(r.url);
        const type = optional(r.type, 60);
        return url && /^(image|video)\//.test(type)
          ? [{ url, type, name: optional(r.name, 120) }]
          : [];
      } catch {
        return [];
      }
    })
    .slice(0, 10);
}

/** A username safe to show as @handle. */
export function publicHandle(value: unknown) {
  const h = typeof value === "string" ? value.trim() : "";
  return /^[\p{L}\p{N}_.-]{1,40}$/u.test(h) ? h : null;
}
/** Every topic in the content's language (legacy PostingTags), not only five English names. */
export function projectTags(value: unknown, language = "") {
  const arabic = /^ar/i.test(language);
  const out: string[] = [];
  for (const t of Array.isArray(value) ? value : []) {
    if (!t || typeof t !== "object") continue;
    const r = t as Record<string, unknown>;
    const name =
      (arabic ? optional(r.arabicName, 60) : "") ||
      optional(r.englishName, 60) ||
      optional(r.arabicName, 60);
    if (name && !out.includes(name)) out.push(name);
  }
  return out.slice(0, 50);
}
/** The API stamps LastModified on every save; only a later change counts as an edit. */
export function editedAfter(created: string | null, modified: unknown) {
  if (
    !created ||
    typeof modified !== "string" ||
    Number.isNaN(Date.parse(modified))
  )
    return null;
  return Date.parse(modified) - Date.parse(created) > 60_000 ? modified : null;
}

/**
 * When the author last edited the content. The API's explicit `editedAt` (#481; null = never
 * edited) wins; an API without it falls back to inferring an edit from `lastModified`.
 */
export function editedTime(
  created: string | null,
  row: Record<string, unknown>,
) {
  if (!("editedAt" in row)) return editedAfter(created, row.lastModified);
  const edited = row.editedAt;
  return typeof edited === "string" && !Number.isNaN(Date.parse(edited))
    ? edited
    : null;
}

export function projectFeedPost(value: unknown): FeedPost {
  const p = record(value);
  const id = String(p.id ?? "");
  if (!entityId(id)) throw Error("Invalid post id");
  const a = p.author == null ? null : record(p.author);
  const name =
    [a?.firstName, a?.lastName]
      .map((n) => optional(n, 80))
      .filter(Boolean)
      .join(" ") || "Community member";
  const profileId = a && entityId(String(a.id ?? "")) ? String(a.id) : null;
  const created =
    typeof p.createdAt === "string" && !Number.isNaN(Date.parse(p.createdAt))
      ? p.createdAt
      : null;
  const tags = projectTags(p.tags, optional(p.language, 20));
  const media = projectMedia(p.medias);

  return {
    id,
    title: text(p.title, 256),
    content: text(p.content),
    author: {
      name,
      initials: name
        .split(/\s+/)
        .map((w) => Array.from(w)[0] ?? "")
        .join("")
        .slice(0, 2)
        .toUpperCase(),
      profileId,
      handle: publicHandle(a?.username),
      jobTitle: optional(a?.jobTitle, 80),
    },
    createdAt: created,
    editedAt: editedTime(created, p),
    upvotes: count(p.upvotes),
    downvotes: count(p.downvotes),
    replies: count(p.comments ?? 0),
    vote: p.isUpvoted === true ? "up" : p.isDownvoted === true ? "down" : null,
    tags,
    media: media.slice(0, 10),
  };
}

/** Invalid rows are dropped so one bad record never blanks the feed. */
export function projectFeedPage(value: unknown): FeedPage {
  const v = record(value);
  if (!Array.isArray(v.posts)) throw Error("Invalid feed");
  const posts = v.posts.flatMap((row) => {
    try {
      return [projectFeedPost(row)];
    } catch {
      return [];
    }
  });
  const info = v.pageInfo == null ? null : record(v.pageInfo);
  const next =
    info?.hasNextPage === true
      ? {
          after:
            typeof info.endCursor === "number" &&
            Number.isFinite(info.endCursor)
              ? info.endCursor
              : null,
          lastIdCursor:
            typeof info.nextIdCursor === "string" ? info.nextIdCursor : null,
          embedding: typeof info.embedding === "string" ? info.embedding : null,
        }
      : null;
  return { posts, next };
}

/** Merge pages without duplicates; later copies (fresher counts) win. */
export function mergePosts(existing: FeedPost[], incoming: FeedPost[]) {
  const byId = new Map(existing.map((p) => [p.id, p]));
  const order = existing.map((p) => p.id);
  for (const p of incoming) {
    if (!byId.has(p.id)) order.push(p.id);
    byId.set(p.id, p);
  }
  return order.map((id) => {
    const post = byId.get(id);
    if (!post) throw Error("Missing merged post");
    return post;
  });
}

export function orderPosts(posts: FeedPost[], order: FeedOrder) {
  if (order === "Recommended") return posts;
  const score = (post: FeedPost) => {
    switch (order) {
      case "Recent":
        return post.createdAt ? Date.parse(post.createdAt) : 0;
      case "Most upvoted":
        return post.upvotes - post.downvotes;
      case "Trending":
        return post.upvotes + post.downvotes + post.replies;
    }
  };
  return posts
    .map((post, index) => ({ post, index }))
    .sort((a, b) => score(b.post) - score(a.post) || a.index - b.index)
    .map(({ post }) => post);
}

/** Apply a vote locally the way the API toggles it, for optimistic display. */
export function applyVote<
  T extends { upvotes: number; downvotes: number; vote: "up" | "down" | null },
>(post: T, direction: "up" | "down"): T {
  let { upvotes, downvotes } = post;
  if (post.vote === "up") upvotes--;
  if (post.vote === "down") downvotes--;
  const vote = post.vote === direction ? null : direction;
  if (vote === "up") upvotes++;
  if (vote === "down") downvotes++;
  return { ...post, upvotes, downvotes, vote };
}

// Post form rules mirror CreatePostRequestValidator plus the Span C03 copy.
// Any script tag opening or closing (stricter than the API, which only rejects complete pairs).
const scriptTag = /<\/?\s*script\b/i;
const htmlTag = /<[^>]+>/;
const dangerous = /(javascript:|data:text\/html|on\w+\s*=)/i;
const words = (s: string) => s.trim().split(/\s+/u).filter(Boolean).length;
export type PostForm = { title: string; content: string };
export type PostErrors = Partial<Record<keyof PostForm, string>>;
export function validatePost({ title, content }: PostForm): PostErrors {
  const errors: PostErrors = {};
  const t = title.trim();
  const c = content.trim();
  if (words(t) < 3) errors.title = "Use at least 3 words.";
  else if (t.length > 256) errors.title = "Use 256 characters or fewer.";
  else if (htmlTag.test(t)) errors.title = "Remove HTML tags from the title.";
  if (words(c) < 10) errors.content = "Use at least 10 words.";
  else if (c.length > 5000) errors.content = "Use 5,000 characters or fewer.";
  else if (scriptTag.test(c) || dangerous.test(c))
    errors.content = "Remove script or link code from the details.";
  return errors;
}
/**
 * Edit rules mirror EditPostRequestValidator (nonempty, bounded, no markup) plus the legacy
 * three-character minimum. Word counts apply only when a question is first published.
 */
export function validatePostEdit({ title, content }: PostForm): PostErrors {
  const errors: PostErrors = {};
  const t = title.trim();
  const c = content.trim();
  if (Array.from(t).length < 3) errors.title = "Use at least 3 characters.";
  else if (t.length > 256) errors.title = "Use 256 characters or fewer.";
  else if (htmlTag.test(t)) errors.title = "Remove HTML tags from the title.";
  if (Array.from(c).length < 3) errors.content = "Use at least 3 characters.";
  else if (c.length > 5000) errors.content = "Use 5,000 characters or fewer.";
  else if (scriptTag.test(c) || dangerous.test(c))
    errors.content = "Remove script or link code from the details.";
  return errors;
}

// One media rule set (src/contracts/media.ts) for pickers, uploads and create requests.
export {
  uploadTypes as postMediaTypes,
  maxAttachments as maxPostMedia,
} from "./media";
