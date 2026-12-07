import { apiSlice } from "../api/apiSlice";
import { CreateJobOfferRequest, JobOfferResponse, JobResponse } from "./types";

const offerListTag = { type: "JobOffer" as const, id: "LIST" };

export const jobOffersApiSlice = apiSlice.injectEndpoints({
	endpoints: (builder) => ({
		acceptOffer: builder.mutation<JobResponse, string>({
			query: (offerId) => ({ url: `/jobs/offers/${offerId}/accept`, method: "PATCH" }),
			invalidatesTags: ["Job", "JobOffer", "JobPosting"],
			onQueryStarted: async (offerId, lifecycleApi) => {
				lifecycleApi.dispatch(jobOffersApiSlice.util.updateQueryData("getMyJobOffers", undefined, (offers) => offers.filter((offer) => offer.id !== offerId)));
				lifecycleApi.dispatch(jobOffersApiSlice.util.updateQueryData("getReceivedJobOffers", undefined, (offers) => offers.filter((offer) => offer.id !== offerId)));
				try {
					await lifecycleApi.queryFulfilled;
				} catch {
					lifecycleApi.dispatch(jobOffersApiSlice.util.invalidateTags([offerListTag]));
				}
			},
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
			onQueryStarted: async ({ id }, lifecycleApi) => {
				lifecycleApi.dispatch(jobOffersApiSlice.util.updateQueryData("getReceivedJobOffers", undefined, (offers) => {
					const index = offers.findIndex((offer) => offer.id === id);
					if (index !== -1) offers.splice(index, 1);
				}));
				try {
					await lifecycleApi.queryFulfilled;
				} catch {
					lifecycleApi.dispatch(jobOffersApiSlice.util.invalidateTags([offerListTag]));
				}
			},
		}),

		deleteJobOffer: builder.mutation<null, string>({
			query: (id) => ({ url: `/jobs/offers/${id}`, method: "DELETE" }),
			invalidatesTags: (_result, _error, id) => [offerListTag, { type: "JobOffer", id: "LIST" }, { type: "JobOffer", id }, "Job", "JobPosting"],
			onQueryStarted: async (id, lifecycleApi) => {
				lifecycleApi.dispatch(jobOffersApiSlice.util.updateQueryData("getMyJobOffers", undefined, (offers) => {
					const index = offers.findIndex((offer) => offer.id === id);
					if (index !== -1) offers.splice(index, 1);
				}));
				try {
					await lifecycleApi.queryFulfilled;
				} catch {
					lifecycleApi.dispatch(jobOffersApiSlice.util.invalidateTags([offerListTag]));
				}
			},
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
