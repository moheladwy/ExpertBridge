import { apiSlice } from "../api/apiSlice";
import { JobResponse } from "./types";

export const jobsApiSlice = apiSlice.injectEndpoints({
	endpoints: (builder) => ({
		getMyJobs: builder.query<JobResponse[], void>({
			query: () => "/jobs",
			providesTags: (result) => [
				{ type: "Job", id: "LIST" },
				...(result ?? []).map(({ id }) => ({ type: "Job" as const, id })),
			],
		}),

		getJobById: builder.query<JobResponse, string>({
			query: (jobId) => `/jobs/${jobId}`,
			providesTags: (result, error, id) => [{ type: "Job", id }],
		}),

		acceptApplication: builder.mutation<JobResponse, string>({
			query: (applicationId) => ({ url: `/jobs/applications/${applicationId}/accept`, method: "PATCH" }),
			invalidatesTags: [{ type: "Job", id: "LIST" }, "JobPosting"],
		}),
	}),
});

export const {
	useGetMyJobsQuery,
	useGetJobByIdQuery,
	useAcceptApplicationMutation,
} = jobsApiSlice;
