import {
	ProfileHistoryArgs,
	ProfileHistoryPage,
	profileHistoryQuery,
	nextProfileHistoryPage,
	profileHistoryTags,
} from "../profiles/profileHistory";
import { apiSlice } from "../api/apiSlice";
import {
	editIntent,
	runOptimistic,
	serializedQueryFn,
	trackLocatedRead,
	voteIntent,
} from "../api/optimisticEntity";
import {
	AddCommentRequest,
	AddReplyRequest,
	Comment,
	CommentResponse,
	DeleteCommentRequest,
	UpdateCommentRequest,
} from "./types";

const commentResponseTransformer = (c: CommentResponse): Comment => ({
	...c,
	createdAt: new Date(c.createdAt).toISOString(),
	lastModified: c.lastModified
		? new Date(c.lastModified).toISOString()
		: undefined,
	replies: c.replies?.map(
		(r) =>
			({
				...r,
				createdAt: new Date(r.createdAt).toISOString(),
			}) as Comment
	),
});

const commentsResponseTransformer = (response: CommentResponse[]) => {
	return response.map(commentResponseTransformer);
};

export const commentsApiSlice = apiSlice.injectEndpoints({
	endpoints: (builder) => ({
		getProfileCommentsPaged: builder.infiniteQuery<ProfileHistoryPage<Comment>, ProfileHistoryArgs, number>({
			query: ({ queryArg, pageParam }) => profileHistoryQuery("comments", queryArg, pageParam),
			infiniteQueryOptions: { initialPageParam: 1, getNextPageParam: nextProfileHistoryPage },
			transformResponse: (response: ProfileHistoryPage<CommentResponse>) => ({
				...response,
				data: response.data.map(commentResponseTransformer),
			}),
			providesTags: (result, _error, { profileId }) => [
				...profileHistoryTags("comments", profileId),
				...(result?.pages.flatMap(page => page.data.flatMap(comment => comment.postId
					? [{ type: "ProfileHistoryPost" as const, id: comment.postId }] : [])) ?? []),
			],
		}),

		getCommentsByPostId: builder.query<Comment[], string>({
			query: (postId) => `/posts/${postId}/comments`,
			onQueryStarted: trackLocatedRead("comment", "getCommentsByPostId"),
			transformResponse: commentsResponseTransformer,
			providesTags: (result = [], error, arg) => [
				{ type: "Comment", id: `LIST/${arg}` } as const,
				...result.map(({ id }) => ({ type: "Comment", id }) as const),
			],
		}),

		getCommentsByJobPostingId: builder.query<Comment[], string>({
			query: (jobPostingId) => `/jobPostings/${jobPostingId}/comments`,
			onQueryStarted: trackLocatedRead("comment", "getCommentsByJobPostingId"),
			transformResponse: commentsResponseTransformer,
			providesTags: (result = [], error, arg) => [
				{ type: "Comment", id: `LIST-JOB/${arg}` } as const,
				...result.map(({ id }) => ({ type: "Comment", id }) as const),
			],
		}),

		getCommentsByUserId: builder.query<Comment[], string>({
			query: (profileId) => `/profiles/${profileId}/comments`,
			onQueryStarted: trackLocatedRead("comment", "getCommentsByUserId"),
			transformResponse: commentsResponseTransformer,
			providesTags: (result = [], error, arg) => [
				{ type: "Comment", id: `LIST/${arg}` } as const,
				...result.map(({ id }) => ({ type: "Comment", id }) as const),
			],
		}),

		getComment: builder.query<Comment, string>({
			query: (commentId) => `/comments/${commentId}`,
			onQueryStarted: trackLocatedRead("comment", "getComment"),
			providesTags: (result, error, arg) => [
				{ type: "Comment", id: arg },
			],
			transformResponse: commentResponseTransformer,
		}),

		createComment: builder.mutation<Comment, AddCommentRequest>({
			query: (initialComment) => ({
				url: "/comments",
				method: "POST",
				body: initialComment,
			}),
			transformResponse: commentResponseTransformer,
			// invalidatesTags: (result, error, arg) => [
			//   { type: 'Comment', id: `LIST/${arg.postId}` },
			//   { type: 'Comment', id: arg.parentCommentId || '' } as const,
			// ],
			invalidatesTags: (result, error) => !error && result ? [
				...profileHistoryTags("comments", result.authorId),
				...(result.postId ? [{ type: "ProfileHistoryPost" as const, id: result.postId }] : []),
			] : [],
			onQueryStarted: async (request, lifecycleApi) => {
				try {
					const { data: createdComment } =
						await lifecycleApi.queryFulfilled;
					const getCommentsByPostPatchResult = lifecycleApi.dispatch(
						commentsApiSlice.util.updateQueryData(
							"getCommentsByPostId",
							request.postId!,
							(draft) => {
								if (!createdComment.postId) return;

								Object.assign(
									draft,
									draft.concat(createdComment)
								);
								console.log(draft);
							}
						)
					);

					const getCommentsByJobPatchResult = lifecycleApi.dispatch(
						commentsApiSlice.util.updateQueryData(
							"getCommentsByJobPostingId",
							request.jobPostingId!,
							(draft) => {
								if (!createdComment.jobPostingId) return;

								Object.assign(
									draft,
									draft.concat(createdComment)
								);
								console.log(draft);
							}
						)
					);

					const getCommentsByUserPatchResult = lifecycleApi.dispatch(
						commentsApiSlice.util.updateQueryData(
							"getCommentsByUserId",
							createdComment.authorId,
							(draft) => {
								Object.assign(
									draft,
									draft.concat(createdComment)
								);
								console.log(draft);
							}
						)
					);

					const getCommentPatchResult = lifecycleApi.dispatch(
						commentsApiSlice.util.upsertQueryData(
							"getComment",
							createdComment.id,
							createdComment
						)
					);
				} catch {
					console.error("Comment creation failed");
				}
			},
		}),

		createReply: builder.mutation<Comment, AddReplyRequest>({
			query: (initialComment) => ({
				url: "/comments",
				method: "POST",
				body: initialComment,
			}),
			transformResponse: commentResponseTransformer,
			invalidatesTags: (result, error) => !error && result ? [
				...profileHistoryTags("comments", result.authorId),
				...(result.postId ? [{ type: "ProfileHistoryPost" as const, id: result.postId }] : []),
			] : [],
			onQueryStarted: async (request, lifecycleApi) => {
				try {
					const { data: createdReply } =
						await lifecycleApi.queryFulfilled;
					const getCommentsByPostPatchResult = lifecycleApi.dispatch(
						commentsApiSlice.util.updateQueryData(
							"getCommentsByPostId",
							request.postId!,
							(draft) => {
								if (!createdReply.postId) return;

								const parent = draft.find(
									(c) => c.id === request.parentCommentId
								);
								if (parent) {
									Object.assign(parent, {
										...parent,
										replies: (parent.replies || []).concat(
											createdReply
										),
									});
								}
							}
						)
					);

					const getCommentsByJobPatchResult = lifecycleApi.dispatch(
						commentsApiSlice.util.updateQueryData(
							"getCommentsByJobPostingId",
							request.jobPostingId!,
							(draft) => {
								if (!createdReply.jobPostingId) return;

								const parent = draft.find(
									(c) => c.id === request.parentCommentId
								);
								if (parent) {
									Object.assign(parent, {
										...parent,
										replies: (parent.replies || []).concat(
											createdReply
										),
									});
								}
							}
						)
					);

					const getCommentPatchResult = lifecycleApi.dispatch(
						commentsApiSlice.util.updateQueryData(
							"getComment",
							request.parentCommentId,
							(draft) => {
								Object.assign(draft, {
									...draft,
									replies: (draft.replies || []).concat(
										createdReply
									),
								});
							}
						)
					);
				} catch {
					console.error("Reply creation failed");
				}
			},
		}),

		upvoteComment: builder.mutation<Comment, Comment>({
			queryFn: serializedQueryFn(
				(comment: Comment) => `comment:vote:${comment.id}` as const,
				(comment) => ({ url: `comments/${comment.id}/upvote`, method: "PATCH" }),
				commentResponseTransformer
			),
			invalidatesTags: (_result, error, { authorId }) => error ? [] : profileHistoryTags("comments", authorId),
			onQueryStarted: (comment, lifecycleApi) =>
				runOptimistic(lifecycleApi, voteIntent("comment", comment, "up")),
		}),

		downvoteComment: builder.mutation<Comment, Comment>({
			queryFn: serializedQueryFn(
				(comment: Comment) => `comment:vote:${comment.id}` as const,
				(comment) => ({ url: `comments/${comment.id}/downvote`, method: "PATCH" }),
				commentResponseTransformer
			),
			invalidatesTags: (_result, error, { authorId }) => error ? [] : profileHistoryTags("comments", authorId),
			onQueryStarted: (comment, lifecycleApi) =>
				runOptimistic(lifecycleApi, voteIntent("comment", comment, "down")),
		}),

		updateComment: builder.mutation<Comment, UpdateCommentRequest>({
			queryFn: serializedQueryFn(
				(request: UpdateCommentRequest) => `comment:edit:${request.commentId}` as const,
				(request) => ({
					url: `/comments/${request.commentId}`,
					method: "PATCH",
					body: request,
				}),
				(comment: Comment) => comment
			),
			invalidatesTags: (_result, error, { authorId }) => error ? [] : profileHistoryTags("comments", authorId),
			onQueryStarted: (request, lifecycleApi) =>
				runOptimistic(lifecycleApi, editIntent("comment", request.commentId, request)),
		}),

		deleteComment: builder.mutation<void, DeleteCommentRequest>({
			query: (request) => ({
				url: `/comments/${request.commentId}`,
				method: "DELETE",
			}),
			invalidatesTags: (_result, error, arg) => error ? [] : [
				{ type: "Comment", id: `LIST/${arg.authorId}` },
				...profileHistoryTags("comments", arg.authorId),
				...(arg.postId ? [{ type: "ProfileHistoryPost" as const, id: arg.postId }] : []),
			],
			onQueryStarted: async (request, lifecycleApi) => {
				try {
					const response = await lifecycleApi.queryFulfilled;

					const getCommentsByPostPatchResult = lifecycleApi.dispatch(
						commentsApiSlice.util.updateQueryData(
							"getCommentsByPostId",
							request.postId!,
							(draft) => {
								if (!request.postId) return;

								Object.assign(
									draft,
									draft.filter(
										(c) => c.id !== request.commentId
									)
								);
							}
						)
					);

					const getCommentsByJobPatchResult = lifecycleApi.dispatch(
						commentsApiSlice.util.updateQueryData(
							"getCommentsByJobPostingId",
							request.jobPostingId!,
							(draft) => {
								if (!request.jobPostingId) return;

								Object.assign(
									draft,
									draft.filter(
										(c) => c.id !== request.commentId
									)
								);
							}
						)
					);

					const getCommentPatchResult = lifecycleApi.dispatch(
						commentsApiSlice.util.updateQueryData(
							"getComment",
							request.commentId,
							(draft) => {
								Object.assign(draft, null);
							}
						)
					);

					// Handle reply deletion
					if (request.parentCommentId) {
						const getCommentsByPostPatchResult =
							lifecycleApi.dispatch(
								commentsApiSlice.util.updateQueryData(
									"getCommentsByPostId",
									request.postId!,
									(draft) => {
										if (!request.postId) return;

										const parent = draft.find(
											(c) =>
												c.id === request.parentCommentId
										);
										if (parent) {
											Object.assign(parent, {
												...parent,
												replies: (
													parent.replies || []
												).filter(
													(r) =>
														r.id !==
														request.commentId
												),
											});
										}
									}
								)
							);

						const getCommentsByJobPatchResult =
							lifecycleApi.dispatch(
								commentsApiSlice.util.updateQueryData(
									"getCommentsByJobPostingId",
									request.jobPostingId!,
									(draft) => {
										if (!request.jobPostingId) return;

										const parent = draft.find(
											(c) =>
												c.id === request.parentCommentId
										);
										if (parent) {
											Object.assign(parent, {
												...parent,
												replies: (
													parent.replies || []
												).filter(
													(r) =>
														r.id !==
														request.commentId
												),
											});
										}
									}
								)
							);

						const getCommentPatchResult = lifecycleApi.dispatch(
							commentsApiSlice.util.updateQueryData(
								"getComment",
								request.parentCommentId,
								(draft) => {
									Object.assign(draft, {
										...draft,
										replies: (draft.replies || []).filter(
											(r) => r.id !== request.commentId
										),
									});
								}
							)
						);
					}
				} catch {
					console.error("error while deleting post");
				}
			},
		}),
	}),
});

export const {
	useGetProfileCommentsPagedInfiniteQuery,
	useGetCommentQuery,
	useGetCommentsByPostIdQuery,
	useGetCommentsByJobPostingIdQuery,
	useGetCommentsByUserIdQuery,
	useCreateCommentMutation,
	useCreateReplyMutation,
	useUpvoteCommentMutation,
	useDownvoteCommentMutation,
	useDeleteCommentMutation,
	useUpdateCommentMutation,
} = commentsApiSlice;
