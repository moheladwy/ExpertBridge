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
import { useProven, ProofNotice, proofPage } from "../visibility";
import { AutoPage } from "../paging";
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
  // `since` marks when the attempt's request started: only proofs requested for this attempt
  // count, so a new query, filter, resubmission or retry never reuses an older answer (#413 L1).
  const [result, setResult] = useState<
    | { key: string; data: Results; since: number }
    | { key: string; error: true }
    | null
  >(null);
  // Results show a page at a time (about one viewport); only those plus a short lookahead are
  // proven, and "Show more" or reaching the end reveals the next page, up to the API's 100.
  const [reveal, setReveal] = useState({ key: "", count: proofPage });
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
        if (live) setResult({ key, data, since });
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
  const shown = reveal.key === key ? reveal.count : proofPage;
  // Only posts and jobs proven public for this attempt are shown, in order (#413 K5, L1).
  const proven = useProven(
    kind === "p" ? "post" : "job",
    data && data.kind !== "u" ? data.ids : [],
    {
      since: current && "since" in current ? current.since : undefined,
      show: shown,
    },
  );
  const posts =
    data?.kind === "p" ? present(state, "post", proven.visible) : [];
  const jobs =
    data?.kind === "jobs" ? present(state, "job", proven.visible) : [];
  const gated = !!data && data.kind !== "u";
  const showMore = () => {
    setReveal({ key, count: shown + proofPage });
  };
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
          ) : !current || (proven.pending && count === 0) ? (
            <p className="muted">Searching…</p>
          ) : failed ? (
            <p className="alert">Search is unavailable. Try again.</p>
          ) : gated && (proven.pending || proven.more) ? (
            // Counts only what is shown: unchecked matches are not claimed as results.
            <p>
              Showing {count} {count === 1 ? "result" : "results"} for “
              <bdi>{query}</bdi>”
            </p>
          ) : (
            <p>
              {count} {count === 1 ? "result" : "results"} for “
              <bdi>{query}</bdi>”
              {returned >= searchLimit && !proven.unknown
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
        {gated && proven.more && (
          // Stays in place while the shown page is checked; reaching it loads the next page too.
          <button
            type="button"
            className="btn outline"
            aria-busy={proven.pending || undefined}
            onClick={showMore}
          >
            Show more results
          </button>
        )}
        <ProofNotice proven={proven} one="result" many="results" />
        <AutoPage
          enabled={gated && proven.more && !proven.pending}
          onVisible={showMore}
        />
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
