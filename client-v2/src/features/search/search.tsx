"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { Icon } from "@/design-system/identity";
import { trustedOrigin } from "@/contracts/origin";
import { formatMoney, type JobPosting } from "@/contracts/job";
import type { FeedPost } from "@/contracts/post";
import {
  jobFilterParams,
  readJobFilters,
  searchQuery,
  type JobFilters,
  type PersonResult,
} from "@/contracts/profile";
import { useAccess } from "../access";
import { ago, Byline } from "../posts/post-card";

export type Kind = "p" | "u" | "jobs";
type Results =
  | { kind: "p"; rows: FeedPost[] }
  | { kind: "u"; rows: PersonResult[] }
  | { kind: "jobs"; rows: JobPosting[] };

/** C15–C17: the URL is the only search state, so refresh, back and shared links reproduce results. */
export function Search({ kind }: { kind: Kind }) {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const access = useAccess();
  const session = access.kind === "ready" ? access.session : null;
  const filters = readJobFilters(params);
  const query = searchQuery(params.get("query"));
  const signature =
    kind === "jobs" ? jobFilterParams(filters).toString() : query;
  const [draft, setDraft] = useState({ sig: signature, filters });
  if (draft.sig !== signature) setDraft({ sig: signature, filters });
  const [result, setResult] = useState<
    { sig: string; data: Results } | { sig: string; error: true } | null
  >(null);
  const inputId = useId();
  const ready = access.kind !== "checking";
  useEffect(() => {
    if (!ready || !query) return;
    let live = true;
    const api = trustedOrigin(process.env.NEXT_PUBLIC_API_URL);
    const key = kind + ":" + signature;
    import("@/browser/profiles")
      .then(async (p): Promise<Results> =>
        kind === "p"
          ? { kind, rows: await p.searchPosts(session, api, query) }
          : kind === "u"
            ? { kind, rows: await p.searchPeople(session, api, query) }
            : {
                kind,
                rows: await p.searchJobs(
                  session,
                  api,
                  readJobFilters(new URLSearchParams(signature)),
                ),
              },
      )
      .then((data) => {
        if (live) setResult({ sig: key, data });
      })
      .catch(() => {
        if (live) setResult({ sig: key, error: true });
      });
    return () => {
      live = false;
    };
  }, [ready, query, kind, signature, session]);
  const current =
    result && result.sig === kind + ":" + signature ? result : null;
  const go = (f: JobFilters) => {
    const p =
      kind === "jobs"
        ? jobFilterParams(f)
        : new URLSearchParams(f.query ? { query: f.query } : {});
    router.push(path + (p.size ? "?" + p : ""));
  };
  const tabHref = (k: Kind) =>
    `/search/${k}` + (query ? "?query=" + encodeURIComponent(query) : "");
  const count = current && "data" in current ? current.data.rows.length : 0;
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
            go({ ...f, query: searchQuery(f.query) });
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
          ) : !current ? (
            <p className="muted">Searching…</p>
          ) : "error" in current ? (
            <p className="alert">Search is unavailable. Try again.</p>
          ) : (
            <p>
              {count} {count === 1 ? "result" : "results"} for “
              <bdi>{query}</bdi>”
            </p>
          )}
        </div>
        {current &&
          "data" in current &&
          current.data.kind === "p" &&
          current.data.rows.map((post) => (
            <article className="stack card" key={post.id}>
              <Byline post={post} />
              <h2 className="eb-h3">
                <Link
                  className="titleBtn"
                  href={"/posts/" + post.id}
                  dir="auto"
                >
                  {post.title}
                </Link>
              </h2>
              <p className="eb-clamp" dir="auto">
                {post.content}
              </p>
            </article>
          ))}
        {current &&
          "data" in current &&
          current.data.kind === "u" &&
          current.data.rows.map((person) => (
            <article className="stack card" key={person.id}>
              <div className="by">
                <span className="avatar" aria-hidden="true">
                  {person.initials || "?"}
                </span>
                <div>
                  <b>
                    <bdi>{person.name}</bdi>
                  </b>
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
        {current &&
          "data" in current &&
          current.data.kind === "jobs" &&
          current.data.rows.map((job) => (
            <article className="stack card" key={job.id}>
              <div className="between">
                <span className="small muted">
                  <bdi>{job.area}</bdi>
                </span>
                <b className="mono">{formatMoney(job.budget)}</b>
              </div>
              <h2 className="eb-h3">
                <Link className="titleBtn" href={"/job/" + job.id} dir="auto">
                  {job.title}
                </Link>
              </h2>
              <p className="eb-clamp" dir="auto">
                {job.content}
              </p>
              <small>
                <bdi>{job.author.name}</bdi>
                {job.createdAt ? " · " + ago(job.createdAt) : ""}
              </small>
            </article>
          ))}
      </div>
      <aside className="stack airy">
        {kind === "jobs" ? (
          <form
            className="stack card"
            aria-label="Filter jobs"
            onSubmit={(e) => {
              e.preventDefault();
              go({ ...f, query: searchQuery(f.query) });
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
