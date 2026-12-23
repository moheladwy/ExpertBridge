import { entityId } from "../contracts/entity";
import {
  profileBody,
  projectHistoryComment,
  projectOwnProfile,
  projectPaged,
  projectPerson,
  projectProfile,
  searchable,
  searchLimit,
  searchQuery,
  validateProfile,
  type JobFilters,
  type ProfileForm,
} from "../contracts/profile";
import { projectFeedPost } from "../contracts/post";
import { listOf, projectJobPosting } from "../contracts/job";
import { apiRequest, ApiFailure, json, type Send } from "./api";
import type { Session } from "./session";

const seg = (id: string) => {
  if (!entityId(id)) throw new ApiFailure("missing");
  return encodeURIComponent(id);
};

export async function ownProfile(session: Session, api: string, send?: Send) {
  return projectOwnProfile(
    await json(
      await apiRequest(session, api, "GET", "/api/profiles", { send }),
    ),
  );
}
export async function publicProfile(
  session: Session | null,
  api: string,
  id: string,
  send?: Send,
) {
  const p = projectProfile(
    await json(
      await apiRequest(session, api, "GET", `/api/profiles/${seg(id)}`, {
        send,
      }),
    ),
  );
  if (p.id !== id) throw new ApiFailure("missing");
  return p;
}
/** PUT the editable fields only: never a contact field, never a flattened skill string. */
export async function updateProfile(
  session: Session,
  api: string,
  form: ProfileForm,
  send?: Send,
  base?: ProfileForm,
) {
  if (Object.keys(validateProfile(form)).length)
    throw new ApiFailure("invalid");
  return projectOwnProfile(
    await json(
      await apiRequest(session, api, "PUT", "/api/profiles", {
        body: profileBody(form, base),
        send,
      }),
    ),
  );
}
/** True or false only from a definite API answer; failures reject instead of guessing. */
export async function usernameAvailable(
  session: Session,
  api: string,
  username: string,
  send?: Send,
) {
  if (!/^[a-zA-Z0-9_.-]{1,256}$/.test(username)) return false;
  const v = await json(
    await apiRequest(
      session,
      api,
      "GET",
      `/api/profiles/is-username-available/${encodeURIComponent(username)}`,
      { send },
    ),
  );
  if (typeof v !== "boolean") throw new ApiFailure("unavailable");
  return v;
}
const history = (page: number) =>
  `?page=${Math.max(1, Math.floor(page))}&pageSize=10&sortBy=createdAt&order=desc`;
export async function profilePosts(
  session: Session | null,
  api: string,
  id: string,
  page: number,
  send?: Send,
) {
  return projectPaged(
    await json(
      await apiRequest(
        session,
        api,
        "GET",
        `/api/profiles/${seg(id)}/posts/paged${history(page)}`,
        { send },
      ),
    ),
    projectFeedPost,
  );
}
export async function profileAnswers(
  session: Session | null,
  api: string,
  id: string,
  page: number,
  send?: Send,
) {
  return projectPaged(
    await json(
      await apiRequest(
        session,
        api,
        "GET",
        `/api/profiles/${seg(id)}/comments/paged${history(page)}`,
        { send },
      ),
    ),
    projectHistoryComment,
  );
}

/** A normalized query within the API's 2–200 rule, or an `invalid` failure before transport. */
function searchTerm(query: string) {
  const q = searchQuery(query);
  if (!searchable(q)) throw new ApiFailure("invalid");
  return q;
}
// The API pages search results (#480: page, X-Has-More, X-Next-Page); these read the first page
// at its maximum size until search gets "show more" beyond it.
const limit = String(searchLimit);
export async function searchPosts(
  session: Session | null,
  api: string,
  query: string,
  send?: Send,
) {
  const p = new URLSearchParams({ query: searchTerm(query), limit });
  return listOf(
    await json(
      await apiRequest(
        session,
        api,
        "GET",
        `/api/search/posts?${p.toString()}`,
        {
          send,
        },
      ),
    ),
    projectFeedPost,
  );
}
export async function searchPeople(
  session: Session | null,
  api: string,
  query: string,
  send?: Send,
) {
  const p = new URLSearchParams({ query: searchTerm(query), limit });
  return listOf(
    await json(
      await apiRequest(
        session,
        api,
        "GET",
        `/api/search/users?${p.toString()}`,
        {
          send,
        },
      ),
    ),
    projectPerson,
  );
}
export async function searchJobs(
  session: Session | null,
  api: string,
  f: JobFilters,
  send?: Send,
) {
  const p = new URLSearchParams({
    query: searchTerm(f.query),
    limit,
    isRemote: String(f.isRemote),
  });
  if (f.area) p.set("area", f.area);
  if (f.minBudget) p.set("minBudget", f.minBudget);
  if (f.maxBudget) p.set("maxBudget", f.maxBudget);
  return listOf(
    await json(
      await apiRequest(
        session,
        api,
        "GET",
        `/api/search/jobs?${p.toString()}`,
        { send },
      ),
    ),
    projectJobPosting,
  );
}
