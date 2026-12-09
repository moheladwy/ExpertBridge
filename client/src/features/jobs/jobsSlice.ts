import { apiSlice } from "../api/apiSlice";
import { JobResponse } from "./types";

export type JobLifecycleStatus = "InProgress" | "PendingClientApproval" | "Completed";

export function getJobLifecycleAction(status: string, isWorker: boolean): {
	status: JobLifecycleStatus;
	label: string;
} | null {
	if (isWorker && status === "Accepted") {
		return { status: "InProgress", label: "Start job" };
	}
	if (isWorker && status === "InProgress") {
		return { status: "PendingClientApproval", label: "Submit for hirer review" };
	}
	if (!isWorker && status === "PendingClientApproval") {
		return { status: "Completed", label: "Approve completion" };
	}
	return null;
}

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

		updateJobStatus: builder.mutation<JobResponse, { jobId: string; status: JobLifecycleStatus }>({
			query: ({ jobId, status }) => ({
				url: `/jobs/${jobId}/status`,
				method: "PATCH",
				body: { status },
			}),
			invalidatesTags: (result, error, { jobId }) => [
				{ type: "Job", id: jobId },
				{ type: "Job", id: "LIST" },
			],
		}),

		acceptApplication: builder.mutation<JobResponse, string>({
			query: (applicationId) => ({ url: `/jobs/applications/${applicationId}/accept`, method: "PATCH" }),
			extraOptions: { maxRetries: 0 },
			invalidatesTags: [{ type: "Job", id: "LIST" }, "JobPosting"],
		}),
		rejectApplication: builder.mutation<void, { applicationId: string; jobPostingId: string }>({
			query: ({ applicationId }) => ({ url: `/jobs/applications/${applicationId}/reject`, method: "PATCH" }),
			extraOptions: { maxRetries: 0 },
			invalidatesTags: (_result, error, { jobPostingId }) =>
				!error || error.status === 409 || error.status === 404
					? [{ type: "JobApplicationList", id: jobPostingId }]
					: [],
		}),
	}),
});

export const {
	useGetMyJobsQuery,
	useGetJobByIdQuery,
	useUpdateJobStatusMutation,
	useAcceptApplicationMutation,
	useRejectApplicationMutation,
} = jobsApiSlice;
