"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { Icon } from "@/design-system/identity";
import { trustedOrigin } from "@/contracts/origin";
import {
  jobFilterParams,
  readJobFilters,
  searchable,
  searchLimit,
  searchMin,
  searchQuery,
  type JobFilters,
  type PersonResult,
} from "@/contracts/profile";
import { pageStore, recentOwner, saveRecent } from "@/browser/recent-searches";
import { visibilityMark, vouch } from "@/browser/visibility";
import { useAccess } from "../access";
import { present, useEntityStore, useStoreState } from "../entities";
import { PostCard } from "../posts/post-card";
import { useCardActions } from "../posts/mutations";
import { JobCard } from "../jobs/jobs-feed";
import { useProven, ProofNotice } from "../visibility";
import { Avatar } from "../profiles/avatar";

export type Kind = "p" | "u" | "jobs";
/**
 * Posts and jobs live in the viewer's store, so a vote, deletion or reply count made in search,
 * a feed or a detail page is the same everywhere; results keep only their IDs and order.
 */
type Results =
  | { kind: "p"; ids: string[] }
  | { kind: "u"; rows: PersonResult[] }
  | { kind: "jobs"; ids: string[] };

/**
 * C15–C17: the URL is the search state, so refresh, back and shared links reproduce results.
 * Results belong to one session, query and attempt; anything else is never shown.
 */
export function Search({ kind }: { kind: Kind }) {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const access = useAccess();
  const session = access.kind === "ready" ? access.session : null;
  const filters = readJobFilters(params);
  const query = searchQuery(params.get("query"));
  const valid = searchable(query);
  const signature =
    kind === "jobs" ? jobFilterParams(filters).toString() : query;
  const [draft, setDraft] = useState({ sig: signature, filters });
  if (draft.sig !== signature) setDraft({ sig: signature, filters });
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<
    { key: string; data: Results } | { key: string; error: true } | null
  >(null);
  const inputId = useId();
  const ready = access.kind !== "checking";
  const key = JSON.stringify([
    session?.key ?? "guest",
    kind,
    signature,
    attempt,
  ]);
  const store = useEntityStore();
  const state = useStoreState(store);
  const cards = useCardActions(store);
  useEffect(() => {
    if (!ready || !valid || !store) return;
    let live = true;
    const api = trustedOrigin(process.env.NEXT_PUBLIC_API_URL);
    const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
    const since = visibilityMark();
    import("@/browser/profiles")
      .then(async (p): Promise<Results> => {
        if (kind === "p") {
          const keep = store.begin("post");
          const rows = await p.searchPosts(session, api, query);
          keep(rows);
          return { kind, ids: ids(rows) };
        }
        if (kind === "u")
          return { kind, rows: await p.searchPeople(session, api, query) };
        const keep = store.begin("job");
        const rows = await p.searchJobs(
          session,
          api,
          readJobFilters(new URLSearchParams(signature)),
        );
        keep(rows);
        return { kind, ids: ids(rows) };
      })
      .then((data) => {
        // Post search applies public visibility; job search does not (#413 K5).
        if (data.kind === "p") vouch("post", data.ids, since);
        if (live) setResult({ key, data });
      })
      .catch(() => {
        if (live) setResult({ key, error: true });
      });
    return () => {
      live = false;
    };
  }, [ready, valid, query, kind, signature, session, key, store]);
  const current = result && result.key === key ? result : null;
  const failed = !!current && "error" in current;
  const data = current && "data" in current ? current.data : null;
  // Only posts and jobs proven public after this mount are shown (#413 K5).
  const proven = useProven(
    kind === "p" ? "post" : "job",
    data && data.kind !== "u" ? data.ids : [],
  );
  const posts =
    data?.kind === "p"
      ? present(state, "post", data.ids).filter((r) => proven.has(r.id))
      : [];
  const jobs =
    data?.kind === "jobs"
      ? present(state, "job", data.ids).filter((r) => proven.has(r.id))
      : [];
  const people = data?.kind === "u" ? data.rows : [];
  const go = (f: JobFilters) => {
    const q = searchQuery(f.query);
    const owner = recentOwner(access);
    if (owner && searchable(q))
      saveRecent(pageStore(), owner, { term: q, kind });
    const p =
      kind === "jobs"
        ? jobFilterParams({ ...f, query: q })
        : new URLSearchParams(q ? { query: q } : {});
    const next = p.toString();
    const now =
      kind === "jobs"
        ? signature
        : new URLSearchParams(query ? { query } : {}).toString();
    // Submitting the same search again (for example after a failure) retries it.
    if (next === now) setAttempt((n) => n + 1);
    else router.push(path + (next ? "?" + next : ""));
  };
  const tabHref = (k: Kind) =>
    `/search/${k}` + (query ? "?query=" + encodeURIComponent(query) : "");
  const count = posts.length + jobs.length + people.length;
  const returned = !data
    ? 0
    : data.kind === "u"
      ? data.rows.length
      : data.ids.length;
  const f = draft.filters;
  return (
    <div className="layout">
      <div className="stack airy">
        <div className="headingline">
          <h1>Search</h1>
        </div>
        <form
          className="search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            go(f);
          }}
        >
          <label htmlFor={inputId} className="eb-visually-hidden">
            Search
          </label>
          <input
            id={inputId}
            type="search"
            name="query"
            maxLength={200}
            dir="auto"
            value={f.query}
            onChange={(e) => {
              setDraft({
                sig: signature,
                filters: { ...f, query: e.target.value },
              });
            }}
          />
          <button type="submit" className="btn">
            <Icon name="search" />
            Search
          </button>
        </form>
        <nav className="tabs" aria-label="Search in">
          {(
            [
              ["p", "Posts"],
              ["u", "People"],
              ["jobs", "Jobs"],
            ] as const
          ).map(([k, label]) => (
            <Link
              key={k}
              className={k === kind ? "tab selected" : "tab"}
              aria-current={k === kind ? "page" : undefined}
              href={tabHref(k)}
            >
              {label}
            </Link>
          ))}
        </nav>
        <div role="status" aria-live="polite">
          {!query ? (
            <p className="muted">Type a word or phrase to search.</p>
          ) : !valid ? (
            <p className="alert">
              Type at least {searchMin} characters to search.
            </p>
          ) : !current || proven.pending ? (
            <p className="muted">Searching…</p>
          ) : failed ? (
            <p className="alert">Search is unavailable. Try again.</p>
          ) : (
            <p>
              {count} {count === 1 ? "result" : "results"} for “
              <bdi>{query}</bdi>”
              {returned >= searchLimit
                ? ` (the ${searchLimit} closest matches)`
                : ""}
            </p>
          )}
        </div>
        {failed && (
          <button
            type="button"
            className="btn outline"
            onClick={() => {
              setAttempt((n) => n + 1);
            }}
          >
            <Icon name="refresh-cw" />
            Try again
          </button>
        )}
        {(posts.length > 0 || jobs.length > 0) && (
          <p role="alert" className={cards.notice ? "alert" : undefined}>
            {cards.notice}
          </p>
        )}
        {posts.map((post) => (
          <PostCard
            key={post.id}
            post={post}
            href={"/posts/" + post.id}
            canVote={cards.canVote}
            busy={cards.voting === post.id}
            onVote={(d) => {
              cards.vote(post, d);
            }}
            remove={cards.remove(post)}
          />
        ))}
        {people.map((person) => (
          <article className="stack card" key={person.id}>
            <div className="by">
              <Avatar photo={person.photo} initials={person.initials} />
              <div>
                <b>
                  <bdi>{person.name}</bdi>
                </b>
                {person.username && (
                  <small className="mono">
                    @<bdi>{person.username}</bdi>
                  </small>
                )}
                {person.jobTitle && <small>{person.jobTitle}</small>}
              </div>
            </div>
            {person.bio && (
              <p className="eb-clamp" dir="auto">
                {person.bio}
              </p>
            )}
            <Link
              className="action"
              href={"/profile/" + person.id}
              aria-label={"View profile: " + person.name}
            >
              View profile
            </Link>
          </article>
        ))}
        {jobs.map((job) => (
          <JobCard
            key={job.id}
            job={job}
            href={"/job/" + job.id}
            canVote={cards.canVote}
            busy={cards.voting === job.id}
            onVote={(d) => {
              cards.vote(job, d);
            }}
            remove={cards.remove(job)}
          />
        ))}
        <ProofNotice proven={proven} one="result" many="results" />
      </div>
      <aside className="stack airy">
        {kind === "jobs" ? (
          <form
            className="stack card"
            aria-label="Filter jobs"
            onSubmit={(e) => {
              e.preventDefault();
              go(f);
            }}
          >
            <h2 className="eb-h3">Filter jobs</h2>
            {(
              [
                ["area", "Area", "text", f.area],
                ["minBudget", "Min. $", "decimal", f.minBudget],
                ["maxBudget", "Max. $", "decimal", f.maxBudget],
              ] as const
            ).map(([k, label, mode, value]) => (
              <div className="field" key={k}>
                <label htmlFor={inputId + k}>{label}</label>
                <input
                  id={inputId + k}
                  inputMode={mode === "decimal" ? "decimal" : undefined}
                  maxLength={120}
                  value={value}
                  onChange={(e) => {
                    setDraft({
                      sig: signature,
                      filters: { ...f, [k]: e.target.value },
                    });
                  }}
                />
              </div>
            ))}
            <label className="row">
              <input
                type="checkbox"
                checked={f.isRemote}
                onChange={(e) => {
                  setDraft({
                    sig: signature,
                    filters: { ...f, isRemote: e.target.checked },
                  });
                }}
              />
              Remote only
            </label>
            <button type="submit" className="btn">
              Apply filters
            </button>
            <button
              type="button"
              className="btn outline"
              onClick={() => {
                go({
                  query: f.query,
                  area: "",
                  minBudget: "",
                  maxBudget: "",
                  isRemote: false,
                });
              }}
            >
              Clear filters
            </button>
          </form>
        ) : (
          <section className="stack card">
            <h2 className="eb-h3">Open work</h2>
            <Link className="btn outline" href="/jobs">
              See all jobs
            </Link>
          </section>
        )}
      </aside>
    </div>
  );
}
