import {
	createEntityAdapter,
	createSelector,
	EntityState,
} from "@reduxjs/toolkit";
import { apiSlice } from "../api/apiSlice";
import {
	editIntent,
	recordRemoval,
	runOptimistic,
	serializedQueryFn,
	trackLocatedRead,
	voteIntent,
} from "../api/optimisticEntity";
import { RootState } from "@/app/store";
import {
	ApplyToJobPostingRequest,
	CreateJobPostingRequest,
	JobApplicationResponse,
	JobPosting,
	JobPostingPaginatedResponse,
	JobPostingResponse,
	JobPostingsInitialPageParam,
	SimilarJobsResponse,
} from "./types";

type JobPostingsState = EntityState<JobPosting, string>;
const jobPostingsAdapter = createEntityAdapter<JobPosting>({
	sortComparer: (a, b) => b.createdAt.localeCompare(a.createdAt),
});

const initialState: JobPostingsState = jobPostingsAdapter.getInitialState();

const jobPostingResponseTransformer = (p: JobPostingResponse): JobPosting => ({
	...p,
	createdAt: new Date(p.createdAt).toISOString(),
	lastModified: p.lastModified
		? new Date(p.lastModified).toISOString()
		: null,
});

const jobPostingsResponseTransformer = (response: JobPostingResponse[]) => {
	console.log(response);
	const postings: JobPosting[] = response.map(jobPostingResponseTransformer);

	return jobPostingsAdapter.setAll(initialState, postings);
};

// TODO: Needs optimization
const transformPagesToFlatPosts = (
	pages: JobPostingPaginatedResponse[] | undefined
) => {
	let allPostings: JobPosting[] = [];

	pages?.forEach((page) => {
		// allPosts = allPosts.concat(page.posts.map(postResponseTransformer));
		allPostings = allPostings.concat(page.jobPostings);
	});

	return allPostings;
};

export const jobPostingsApiSlice = apiSlice.injectEndpoints({
	endpoints: (builder) => ({
		getJobsCursor: builder.infiniteQuery<
			JobPostingPaginatedResponse,
			undefined, // query arg
			JobPostingsInitialPageParam
		>({
			query: ({
				pageParam /*: { pageSize, after, page, embedding }*/,
			}) => {
				return {
					// url: `/posts?${params.toString()}`,
					url: "/jobPostings/feed",
					method: "POST",
					body: pageParam,
				};
			},
			onQueryStarted: trackLocatedRead("jobPosting", "getJobsCursor"),
			providesTags: (result) => [
				{ type: "JobPosting", id: "LIST" },
				...(result?.pages.flatMap((page) => page.jobPostings.map(({ id }) => ({ type: "JobPosting" as const, id }))) ?? []),
			],
			infiniteQueryOptions: {
				initialPageParam: { pageSize: 10, page: 1 },
				getNextPageParam: (
					lastPage,
					allPages,
					lastPageParam,
					allPageParams
				) => {
					if (!lastPage.pageInfo?.hasNextPage) {
						return undefined;
					}

					console.log(lastPageParam);

					return {
						after: lastPage.pageInfo.endCursor,
						pageSize: lastPageParam.pageSize,
						page: lastPageParam.page + 1,
						embedding: lastPage.pageInfo.embedding,
					};
				},
			},
		}),

		getJobPosting: builder.query<JobPosting, string>({
			query: (postingId) => `/jobPostings/${postingId}`,
			onQueryStarted: trackLocatedRead("jobPosting", "getJobPosting"),
			providesTags: (result, error, arg) => [
				{ type: "JobPosting", id: arg },
			],
			transformResponse: jobPostingResponseTransformer,
		}),

		getSimilarJobs: builder.query<SimilarJobsResponse[], string>({
			query: (postingId) => `/jobPostings/${postingId}/similar?limit=5`,
			providesTags: (result, error, arg) => [
				{ type: "SimilarJobs", id: arg },
			],
		}),

		getSuggestedJobs: builder.query<SimilarJobsResponse[], number>({
			query: (limit) => ({
				url: `/jobPostings/suggested?limit=${limit}`,
				method: "GET",
			}),
		}),

		createJobPosting: builder.mutation<JobPosting, CreateJobPostingRequest>(
			{
				query: (initialPosting) => ({
					url: "/jobPostings",
					method: "POST",
					body: initialPosting,
				}),
				transformResponse: jobPostingResponseTransformer,
				onQueryStarted: async (request, lifecycleApi) => {
					try {
						const { data: createdPosting } =
							await lifecycleApi.queryFulfilled;

						const getPostsPatchResult = lifecycleApi.dispatch(
							jobPostingsApiSlice.util.updateQueryData(
								"getJobsCursor",
								undefined,
								(draft) => {
									console.log(draft);
									draft.pages[0].jobPostings.push(
										createdPosting
									);
								}
							)
						);

						const getPostPatchResult = lifecycleApi.dispatch(
							jobPostingsApiSlice.util.upsertQueryData(
								"getJobPosting",
								createdPosting.id,
								createdPosting
							)
						);
					} catch {
						console.error("Job Posting creation failed");
					}
				},
			}
		),

		upvoteJobPosting: builder.mutation<JobPosting, JobPosting>({
			queryFn: serializedQueryFn(
				(posting: JobPosting) => `jobPosting:vote:${posting.id}` as const,
				(posting) => ({ url: `/jobPostings/${posting.id}/upvote`, method: "PATCH" }),
				jobPostingResponseTransformer
			),
			onQueryStarted: (posting, lifecycleApi) =>
				runOptimistic(lifecycleApi, voteIntent("jobPosting", posting, "up")),
		}),

		downvoteJobPosting: builder.mutation<JobPosting, JobPosting>({
			queryFn: serializedQueryFn(
				(posting: JobPosting) => `jobPosting:vote:${posting.id}` as const,
				(posting) => ({ url: `/jobPostings/${posting.id}/downvote`, method: "PATCH" }),
				jobPostingResponseTransformer
			),
			onQueryStarted: (posting, lifecycleApi) =>
				runOptimistic(lifecycleApi, voteIntent("jobPosting", posting, "down")),
		}),

		updateJobPosting: builder.mutation<
			JobPosting,
			{
				postingId: string;
				title?: string;
				content?: string;
				budget?: number;
				area?: string;
			}
		>({
			queryFn: serializedQueryFn(
				(request: { postingId: string }) => `jobPosting:edit:${request.postingId}` as const,
				({ postingId, ...updateData }) => ({
					url: `/jobPostings/${postingId}`,
					method: "PATCH",
					body: updateData,
				}),
				(posting: JobPosting) => posting
			),
			// A failure is reconciled by the optimistic helper; only a success invalidates.
			invalidatesTags: (result, error, request) => error ? [] : [{ type: "JobPosting", id: request.postingId }],
			onQueryStarted: (request, lifecycleApi) =>
				runOptimistic(lifecycleApi, editIntent("jobPosting", request.postingId, request)),
		}),

		deleteJobPosting: builder.mutation<void, string>({
			query: (postingId) => ({
				url: `/jobPostings/${postingId}`,
				method: "DELETE",
			}),
			onQueryStarted: async (postingId, lifecycleApi) => {
				try {
					await lifecycleApi.queryFulfilled;

					// A feed append already in flight carries the pages it read at request start; it gets the
					// same removal when it lands.
					const removalApplied = recordRemoval(lifecycleApi, "jobPosting", postingId);

					// The feed patch must run before the invalidation below. updateQueryData recomputes the
					// feed's provided tags, so {JobPosting, id} stops matching the feed; otherwise an
					// unsubscribed feed would be removed and a subscribed one refetched.
					lifecycleApi.dispatch(
						jobPostingsApiSlice.util.updateQueryData(
							"getJobsCursor",
							undefined,
							(draft) => {
								for (const page of draft.pages) {
									page.jobPostings = page.jobPostings.filter(
										(posting) => posting.id !== postingId
									);
								}
							}
						)
					);

					// Wait until an overlapping feed append has landed and re-applied the removal. Until then the
					// append restores the deleted posting's tag from its carried pages, and the invalidation would
					// evict an unsubscribed feed with every page it had loaded (#461).
					await removalApplied;

					// Unsubscribed entries are removed; subscribed ones refetch and end rejected with 404.
					lifecycleApi.dispatch(
						jobPostingsApiSlice.util.invalidateTags([
							{ type: "JobPosting", id: postingId },
							{ type: "SimilarJobs", id: postingId },
							{ type: "JobApplicationList", id: postingId },
							{ type: "Comment", id: `LIST-JOB/${postingId}` },
						])
					);
				} catch {
					console.error("error while deleting post");
				}
			},
		}),

		applyToJobPosting: builder.mutation<
			JobApplicationResponse,
			ApplyToJobPostingRequest
		>({
			query: (request) => ({
				url: `/jobPostings/${request.jobPostingId}/apply`,
				method: "POST",
				body: request,
			}),
			invalidatesTags: (result, error, request) => [
				{ type: "JobPosting", id: request.jobPostingId },
				"JobPosting",
			],
		}),

		getJobApplications: builder.query<JobApplicationResponse[], string>({
			query: (postingId) => `/jobPostings/${postingId}/applications`,
			providesTags: (_result, _error, id) => ["JobPosting", { type: "JobApplicationList", id }],
		}),
	}),
});

export const {
	useApplyToJobPostingMutation,
	useGetJobApplicationsQuery,
	useGetJobPostingQuery,
	useGetSimilarJobsQuery,
	useGetSuggestedJobsQuery,
	useGetJobsCursorInfiniteQuery,
	useCreateJobPostingMutation,
	useUpvoteJobPostingMutation,
	useDownvoteJobPostingMutation,
	useUpdateJobPostingMutation,
	useDeleteJobPostingMutation,
} = jobPostingsApiSlice;

// // returns the query result object (does not initiate a request)
// export const selectPostsResult = postsApiSlice.endpoints.getPosts.select();

// // Creates memoized selector
// const selectPostsData = createSelector(
// 	selectPostsResult,
// 	(postsResult) => postsResult.data ?? initialState
// );

// export const {
// 	selectAll: selectAllPosts,
// 	selectById: selectPostById,
// 	selectIds: selectpostingIds,
// } = postsAdapter.getSelectors(selectPostsData);

// Calling `someEndpoint.select(someArg)` generates a new selector that will return
// the query result object for a query with those parameters.
// To generate a selector for a specific query argument, call `select(theQueryArg)`.
// In this case, the 'Posts' query has no params, so we don't pass anything to select()
export const selectJobPostingsResult =
	jobPostingsApiSlice.endpoints.getJobsCursor.select(undefined);

const selectJobPostingsData = createSelector(
	selectJobPostingsResult,
	// Fall back to the empty entity state if no response yet.
	(result) => result.data?.pages.flat() ?? []
);

export const selectAllJobPostings = createSelector(
	selectJobPostingsResult,
	(postsResult) => transformPagesToFlatPosts(postsResult?.data?.pages)
);

export const selectJobPostingById = createSelector(
	selectAllJobPostings,
	(state: RootState, postingId: string) => postingId,
	(postings, postingId) =>
		postings.find((posting) => posting.id === postingId)
);
