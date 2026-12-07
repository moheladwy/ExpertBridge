import type { AppDispatch, RootState } from "@/app/store";
import { apiSlice } from "../api/apiSlice";
import { CreateJobOfferRequest, JobOfferResponse, JobResponse } from "./types";

const offerListTag = { type: "JobOffer" as const, id: "LIST" };

type OfferListEndpoint = "getMyJobOffers" | "getReceivedJobOffers";
type OfferCacheApi = { dispatch: AppDispatch; getState: () => Pick<RootState, typeof apiSlice.reducerPath> };

interface OfferMutationGroup {
	pending: number;
	succeeded: boolean;
	recoveries: Array<() => void>;
	listRevisions: Map<OfferListEndpoint, number>;
}

const offerMutations = new Map<string, OfferMutationGroup>();

const beginOfferMutation = (offerId: string) => {
	const group: OfferMutationGroup = offerMutations.get(offerId) ?? {
		pending: 0, succeeded: false, recoveries: [], listRevisions: new Map(),
	};
	group.pending += 1;
	offerMutations.set(offerId, group);
	return group;
};

const finishOfferMutation = (offerId: string, group: OfferMutationGroup, succeeded: boolean) => {
	group.succeeded ||= succeeded;
	group.pending -= 1;
	if (group.pending !== 0) return;
	if (!group.succeeded) {
		for (const restore of group.recoveries) restore();
	}
	offerMutations.delete(offerId);
};

const listQuery = (endpoint: OfferListEndpoint) => endpoint === "getMyJobOffers"
	? jobOffersApiSlice.endpoints.getMyJobOffers
	: jobOffersApiSlice.endpoints.getReceivedJobOffers;

const removeOffer = (lifecycleApi: OfferCacheApi, endpoint: OfferListEndpoint, offerId: string): (() => void) => {
	const offers = listQuery(endpoint).select(undefined)(lifecycleApi.getState()).data;
	const originalIndex = offers?.findIndex((offer) => offer.id === offerId) ?? -1;
	const removed = offers?.find((offer) => offer.id === offerId);
	lifecycleApi.dispatch(jobOffersApiSlice.util.updateQueryData(endpoint, undefined, (offers) => {
		const index = offers.findIndex((offer) => offer.id === offerId);
		if (index !== -1) offers.splice(index, 1);
	}));
	return () => {
		if (!removed) return;
		lifecycleApi.dispatch(jobOffersApiSlice.util.updateQueryData(endpoint, undefined, (offers) => {
			if (offers.some((offer) => offer.id === offerId)) return;
			offers.splice(Math.min(originalIndex, offers.length), 0, removed);
		}));
	};
};

const recoverFailedOffer = async (
	endpoint: OfferListEndpoint,
	restore: () => void,
	lifecycleApi: Pick<OfferCacheApi, "dispatch">,
	group: OfferMutationGroup,
	removalRevision: number,
): Promise<void> => {
	const result = lifecycleApi.dispatch(listQuery(endpoint).initiate(undefined, { subscribe: false, forceRefetch: true }));
	try {
		await result.unwrap();
		group.listRevisions.set(endpoint, (group.listRevisions.get(endpoint) ?? 0) + 1);
	} catch {
		group.recoveries.push(() => {
			// Check when the group settles: a peer may reconcile this list after this request fails.
			if ((group.listRevisions.get(endpoint) ?? 0) === removalRevision) restore();
		});
	}
};

const runOfferRemoval = async (
	offerId: string,
	lifecycleApi: OfferCacheApi & { queryFulfilled: Promise<unknown> },
	endpoints: OfferListEndpoint[],
): Promise<void> => {
	const group = beginOfferMutation(offerId);
	const removals = endpoints.map((endpoint) => ({
		endpoint,
		restore: removeOffer(lifecycleApi, endpoint, offerId),
		revision: group.listRevisions.get(endpoint) ?? 0,
	}));
	let succeeded = false;
	try {
		await lifecycleApi.queryFulfilled;
		succeeded = true;
	} catch {
		await Promise.all(removals.map(({ endpoint, restore, revision }) =>
			recoverFailedOffer(endpoint, restore, lifecycleApi, group, revision)
		));
	} finally {
		finishOfferMutation(offerId, group, succeeded);
	}
};

export const jobOffersApiSlice = apiSlice.injectEndpoints({
	endpoints: (builder) => ({
		acceptOffer: builder.mutation<JobResponse, string>({
			query: (offerId) => ({ url: `/jobs/offers/${offerId}/accept`, method: "PATCH" }),
			invalidatesTags: ["Job", "JobOffer", "JobPosting"],
			onQueryStarted: (offerId, lifecycleApi) => runOfferRemoval(offerId, lifecycleApi, ["getMyJobOffers", "getReceivedJobOffers"]),
		}),

		getMyJobOffers: builder.query<JobOfferResponse[], undefined>({
			query: () => "/jobs/offers",
			providesTags: (result) => [offerListTag, ...(result ?? []).map(({ id }) => ({ type: "JobOffer" as const, id }))],
		}),

		createJobOffer: builder.mutation<JobOfferResponse, CreateJobOfferRequest>({
			query: (request) => ({ url: "/jobs/offers", method: "POST", body: request }),
			invalidatesTags: [offerListTag],
		}),

		getReceivedJobOffers: builder.query<JobOfferResponse[], undefined>({
			query: () => "/jobs/offers/received",
			providesTags: (result) => [offerListTag, ...(result ?? []).map(({ id }) => ({ type: "JobOffer" as const, id }))],
		}),

		getJobOfferById: builder.query<JobOfferResponse, string>({
			query: (id) => `/jobs/offers/${id}`,
			providesTags: (result, error, id) => [{ type: "JobOffer", id }],
		}),

		updateJobOfferStatus: builder.mutation<JobOfferResponse, { id: string; status: "accepted" | "declined" }>({
			query: ({ id, status }) => ({ url: `/jobs/offers/${id}/status`, method: "PATCH", body: { status } }),
			invalidatesTags: (_result, _error, { id }) => [offerListTag, { type: "JobOffer", id }, "Job", "JobPosting"],
			onQueryStarted: ({ id }, lifecycleApi) => runOfferRemoval(id, lifecycleApi, ["getReceivedJobOffers"]),
		}),

		deleteJobOffer: builder.mutation<null, string>({
			query: (id) => ({ url: `/jobs/offers/${id}`, method: "DELETE" }),
			invalidatesTags: (_result, _error, id) => [offerListTag, { type: "JobOffer", id: "LIST" }, { type: "JobOffer", id }, "Job", "JobPosting"],
			onQueryStarted: (id, lifecycleApi) => runOfferRemoval(id, lifecycleApi, ["getMyJobOffers"]),
		}),
	}),
});

export const {
	useAcceptOfferMutation,
	useCreateJobOfferMutation,
	useGetMyJobOffersQuery,
	useGetReceivedJobOffersQuery,
	useGetJobOfferByIdQuery,
	useUpdateJobOfferStatusMutation,
	useDeleteJobOfferMutation,
} = jobOffersApiSlice;
