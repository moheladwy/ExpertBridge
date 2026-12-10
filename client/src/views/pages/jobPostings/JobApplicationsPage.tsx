import React, { useEffect, useRef, useState } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { ArrowLeftCircle as CircleArrowLeft } from "lucide-react";
import {
	UserIcon,
	CurrencyDollarIcon,
	StarIcon,
	BriefcaseIcon,
	CalendarIcon,
	TrophyIcon,
} from "@heroicons/react/24/outline";
import { StarIcon as StarIconSolid } from "@heroicons/react/24/solid";
import { Button } from "@/views/components/ui/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@/views/components/ui/card";
import { Badge } from "@/views/components/ui/badge";
import {
	useGetJobPostingQuery,
	useGetJobApplicationsQuery,
} from "@/features/jobPostings/jobPostingsSlice";
import { useAcceptApplicationMutation, useRejectApplicationMutation } from "@/features/jobs/jobsSlice";
import type { JobApplicationResponse } from "@/features/jobPostings/types";
import defaultProfile from "@/assets/Profile-pic/ProfilePic.svg";
import TimeAgo from "@/views/components/custom/TimeAgo";
import useRefetchOnLogin from "@/hooks/useRefetchOnLogin";

type ApplicationAction = "hire" | "reject";

function serverMessage(data: unknown) {
	if (!data || typeof data !== "object") return undefined;
	// ProblemDetails uses `detail`; the API's 400 handler puts the user-facing reason in `message`.
	const reason = "detail" in data && typeof data.detail === "string" ? data.detail
		: "message" in data && typeof data.message === "string" ? data.message : undefined;
	return reason?.trim() || undefined;
}

function applicationError(error: unknown, action: ApplicationAction) {
	if (error && typeof error === "object" && "status" in error) {
		if (error.status === 404) return "This application is no longer available.";
		if (error.status === 400 && "data" in error) {
			const reason = serverMessage(error.data);
			if (reason) return reason;
		}
		if (error.status === 409 && "data" in error && error.data && typeof error.data === "object" && "code" in error.data) {
			switch (error.data.code) {
				case "application_already_hired": return "This applicant has already been hired.";
				case "application_rejected": return "This application was already rejected.";
				case "application_hire_unverified": return "A previous hire could not be verified. Contact support before trying again.";
			}
		}
	}
	return `Could not ${action === "hire" ? "hire this applicant" : "reject this application"}. Refresh and try again.`;
}

const JobApplicationsPage: React.FC = () => {
	const { jobPostingId } = useParams<{ jobPostingId: string }>();
	const navigate = useNavigate();
	const [selectedApplicant, setSelectedApplicant] = useState<string | null>(
		null
	);
	const inFlight = useRef(new Set<string>());
	const confirmed = useRef(new Set<string>());
	const inFlightAction = useRef(new Map<string, ApplicationAction>());
	const [busyRows, setBusyRows] = useState<ReadonlyMap<string, ApplicationAction>>(new Map());
	const [announcement, setAnnouncement] = useState("");
	const announceTimer = useRef<number | undefined>(undefined);
	useEffect(() => () => { window.clearTimeout(announceTimer.current); }, []);
	// Clear the live region, then restore the message in a later task: screen readers skip a region whose text is
	// set to the same value again (two applicants can share a name). A newer announcement cancels a pending one.
	const announce = (message: string) => {
		window.clearTimeout(announceTimer.current);
		setAnnouncement("");
		announceTimer.current = window.setTimeout(() => { setAnnouncement(message); }, 50);
	};
	const [rejectedRows, setRejectedRows] = useState<ReadonlySet<string>>(new Set());
	const [actionErrors, setActionErrors] = useState<Record<string, string | undefined>>({});
	const [acceptApplication] = useAcceptApplicationMutation();
	const [rejectApplication] = useRejectApplicationMutation();

	// Fetch job posting and applications
	const {
		currentData: jobPosting,
		isLoading: jobLoading,
		error: jobError,
	} = useGetJobPostingQuery(jobPostingId!, { skip: !jobPostingId });

	const {
		currentData: applications,
		isLoading: applicationsLoading,
		error: applicationsError,
		refetch,
	} = useGetJobApplicationsQuery(jobPostingId!, { skip: !jobPostingId });

	useRefetchOnLogin(refetch);

	const formatBudget = (budget: number) => {
		if (budget >= 1000) {
			return `$${(budget / 1000).toFixed(1)}k`;
		}
		return `$${budget}`;
	};

	const renderStars = (rating: number) => {
		const stars = [];
		const fullStars = Math.floor(rating);
		const hasHalfStar = rating % 1 !== 0;

		for (let i = 0; i < fullStars; i++) {
			stars.push(
				<StarIconSolid key={i} className="h-4 w-4 text-yellow-400" />
			);
		}

		if (hasHalfStar) {
			stars.push(
				<div key="half" className="relative">
					<StarIcon className="h-4 w-4 text-muted" />
					<StarIconSolid
						className="absolute inset-0 h-4 w-4 text-yellow-400 overflow-hidden"
						style={{ width: "50%" }}
					/>
				</div>
			);
		}

		const remainingStars = 5 - Math.ceil(rating);
		for (let i = 0; i < remainingStars; i++) {
			stars.push(
				<StarIcon key={`empty-${i}`} className="h-4 w-4 text-muted" />
			);
		}

		return stars;
	};

	const getCostDifference = (offeredCost: number, jobBudget: number) => {
		const difference = offeredCost - jobBudget;
		const percentage = ((difference / jobBudget) * 100).toFixed(0);

		if (difference === 0) {
			return {
				text: "Exact match",
				color: "text-green-600",
				bgColor: "bg-green-100",
			};
		} else if (difference < 0) {
			return {
				text: `${Math.abs(Number(percentage))}% under budget`,
				color: "text-green-600",
				bgColor: "bg-green-100",
			};
		} else {
			return {
				text: `${percentage}% over budget`,
				color: "text-red-600",
				bgColor: "bg-red-100",
			};
		}
	};

	const decide = async (application: JobApplicationResponse, action: ApplicationAction) => {
		const { id, status, jobId, applicant } = application;
		if (!jobPostingId || status !== "Pending" || jobId || confirmed.current.has(id) || inFlight.current.has(id)) return;
		if (action === "reject" && !window.confirm("Reject this application? This cannot be undone.")) return;

		inFlight.current.add(id);
		inFlightAction.current.set(id, action);
		setBusyRows(new Map(inFlightAction.current));
		setActionErrors((errors) => ({ ...errors, [id]: undefined }));
		try {
			if (action === "hire") {
				const job = await acceptApplication(id).unwrap();
				navigate(`/my-jobs/${job.id}`);
			} else {
				await rejectApplication({ applicationId: id, jobPostingId }).unwrap();
				confirmed.current.add(id);
				setRejectedRows(new Set(confirmed.current));
				// Name the applicant so the announcement says whose application was rejected.
				const who = applicant ? `${applicant.firstName} ${applicant.lastName}`.trim() : "";
				announce(who ? `Rejected the application from ${who}.` : "Application rejected.");
				// The clicked button is removed; keep keyboard focus on this row's status instead of losing it.
				document.getElementById(`application-status-${id}`)?.focus();
			}
		} catch (error) {
			setActionErrors((errors) => ({ ...errors, [id]: applicationError(error, action) }));
		} finally {
			inFlight.current.delete(id);
			inFlightAction.current.delete(id);
			setBusyRows(new Map(inFlightAction.current));
		}
	};

	if (jobLoading || applicationsLoading || (!jobPosting && !jobError) || (!applications && !applicationsError)) {
		return (
			<div className="flex justify-center items-center min-h-screen">
				<div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary"></div>
			</div>
		);
	}

	// Branch on the errors, not on data: a rejected refetch keeps the stale payload in currentData.
	if (!jobPosting || !applications || (applicationsError && "status" in applicationsError &&
		[401, 403, 404].some((status) => status === applicationsError.status)) ||
		(jobError && "status" in jobError && [401, 403, 404].includes(jobError.status as number))) {
		return (
			<div className="flex flex-col items-center justify-center min-h-screen">
				<h2 className="text-2xl font-bold text-foreground mb-4">
					Job not found
				</h2>
				<Button
					onClick={() => navigate("/jobs")}
					variant="outline"
					className="rounded-full"
				>
					Back to Jobs
				</Button>
			</div>
		);
	}

	const sortedApplications = [...applications].sort((a, b) => {
		// Sort by cost (ascending) then by application date (descending)
		if (a.offeredCost !== b.offeredCost) {
			return a.offeredCost - b.offeredCost;
		}
		return (
			new Date(b.appliedAt).getTime() - new Date(a.appliedAt).getTime()
		);
	});

	return (
		<div className="w-full flex justify-center">
			<div className="w-5/6 mx-auto py-6 max-sm:w-full">
				{/* Header */}
				<div className="mb-6">
					<div className="flex items-center gap-4 mb-4">
						<button
							onClick={() => navigate(-1)}
							className="cursor-pointer"
						>
							<CircleArrowLeft className="h-6 w-6 text-muted-foreground hover:text-foreground" />
						</button>
						<h1 className="text-3xl font-bold text-foreground">
							Job Applications
						</h1>
					</div>

					{/* Job Summary Card */}
					<Card className="mb-6">
						<CardHeader>
							<CardTitle className="flex items-center justify-between">
								<div className="flex items-center gap-3">
									<BriefcaseIcon className="h-6 w-6 text-primary" />
									<span className="text-xl">
										{jobPosting.title}
									</span>
								</div>
								<Badge
									variant="secondary"
									className="text-lg px-4 py-2"
								>
									{applications?.length || 0} Applications
								</Badge>
							</CardTitle>
						</CardHeader>
						<CardContent>
							<div className="flex items-center justify-between">
								<div className="flex items-center gap-4">
									<div className="flex items-center gap-1 text-muted-foreground">
										<CurrencyDollarIcon className="h-5 w-5" />
										<span className="font-semibold">
											Budget:{" "}
											{formatBudget(jobPosting.budget)}
										</span>
									</div>
									<div className="flex items-center gap-1 text-muted-foreground">
										<CalendarIcon className="h-5 w-5" />
										<TimeAgo
											timestamp={jobPosting.createdAt}
										/>
									</div>
								</div>
								<Button
									onClick={() =>
										navigate(`/jobs/${jobPostingId}`)
									}
									variant="outline"
									size="sm"
								>
									View Job Details
								</Button>
							</div>
						</CardContent>
					</Card>
				</div>

				<p aria-live="polite" className="sr-only">{announcement}</p>
				{applicationsError && <p role="status" className="mb-4 text-muted-foreground">
					Could not refresh applications. Showing the last loaded list.
				</p>}
				{/* Applications List */}
				{!applications || applications.length === 0 ? (
					<Card>
						<CardContent className="text-center py-12">
							<UserIcon className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
							<h3 className="text-lg font-semibold text-foreground mb-2">
								No Applications Yet
							</h3>
							<p className="text-muted-foreground">
								Your job posting hasn't received any
								applications yet. Share it to attract more
								candidates!
							</p>
						</CardContent>
					</Card>
				) : (
					<div className="grid gap-4">
						{sortedApplications?.map((application) => {
							const applicant = application.applicant;
							const costDiff = getCostDifference(
								application.offeredCost,
								jobPosting.budget
							);
							const busyAction = busyRows.get(application.id);
							const busy = busyAction !== undefined;
							const status = application.jobId ? "Hired" : rejectedRows.has(application.id)
								? "Rejected" : application.status;

							return (
								<Card
									key={application.id}
									className={`transition-all duration-200 hover:shadow-lg cursor-pointer ${
										selectedApplicant ===
										application.applicantId
											? "ring-2 ring-primary shadow-lg"
											: ""
									}`}
									onClick={() =>
										setSelectedApplicant(
											selectedApplicant ===
												application.applicantId
												? null
												: application.applicantId
										)
									}
								>
									<CardContent className="p-6">
										<div className="flex items-start justify-between">
											{/* Applicant Info */}
											<div className="flex items-start gap-4 flex-1">
												<Link
													to={`/profile/${applicant?.userId}`}
													onClick={(e) =>
														e.stopPropagation()
													}
												>
													{applicant?.profilePictureUrl ? (
														<img
															src={
																applicant.profilePictureUrl
															}
															alt={`${applicant.firstName}'s profile`}
															className="w-12 h-12 rounded-full object-cover"
														/>
													) : (
														<img
															src={defaultProfile}
															alt="Default profile"
															className="w-12 h-12 rounded-full"
														/>
													)}
												</Link>

												<div className="flex-1">
													<div className="flex items-center gap-2 mb-1">
														<Link
															to={`/profile/${applicant?.userId}`}
															onClick={(e) =>
																e.stopPropagation()
															}
															className="font-semibold text-lg text-foreground hover:text-primary"
														>
															{
																applicant?.firstName
															}{" "}
															{
																applicant?.lastName
															}
														</Link>
														{applicant?.username && (
															<span className="text-sm text-muted-foreground">
																@
																{
																	applicant.username
																}
															</span>
														)}
													</div>

													{/* Applicant Stats */}
													<div className="flex items-center gap-4 mb-2">
														{applicant?.rating && (
															<div className="flex items-center gap-1">
																<div className="flex">
																	{renderStars(
																		applicant.rating
																	)}
																</div>
																<span className="text-sm text-muted-foreground">
																	{applicant.rating.toFixed(
																		1
																	)}
																</span>
															</div>
														)}

														<div className="flex items-center gap-1 text-sm text-muted-foreground">
															<BriefcaseIcon className="h-4 w-4" />
															<span>
																{
																	applicant?.jobsDone
																}{" "}
																jobs completed
															</span>
														</div>
														<div className="flex items-center gap-1 text-sm text-muted-foreground">
															<TrophyIcon className="h-4 w-4" />
															<span>
																{
																	applicant?.reputation
																}{" "}
																reputation
															</span>
														</div>
													</div>

													{applicant?.jobTitle && (
														<p className="text-sm text-muted-foreground mb-2">
															{applicant.jobTitle}
														</p>
													)}

													<div className="flex items-center gap-2 text-sm text-muted-foreground">
														<CalendarIcon className="h-4 w-4" />
														<span>
															Applied{" "}
															<TimeAgo
																timestamp={
																	application.appliedAt
																}
															/>
														</span>
													</div>
												</div>
											</div>

											{/* Cost Info */}
											<div className="text-right">
												<div className="text-2xl font-bold text-foreground mb-1">
													{formatBudget(
														application.offeredCost
													)}
												</div>
												<Badge
													variant="secondary"
													className={`${costDiff.bgColor} ${costDiff.color} border-0`}
												>
													{costDiff.text}
												</Badge>
											</div>
										</div>

										<div className="mt-4 flex flex-wrap items-center gap-3">
										<Badge id={`application-status-${application.id}`} tabIndex={-1} variant="secondary">
											{status ?? "Status unavailable"}
										</Badge>
										{/* A hidden job's details route returns 404, so link only to a job the server reports available. */}
										{status === "Hired" && application.jobId && application.jobAvailable && (
											<Link to={`/my-jobs/${application.jobId}`} className="underline" onClick={(event) => { event.stopPropagation(); }}>
												View job
											</Link>
										)}
										{status === "Pending" && (
											<>
												<Button disabled={busy} aria-busy={busyAction === "hire" || undefined} onClick={(event) => {
													event.stopPropagation();
													void decide(application, "hire");
												}}>{busyAction === "hire" ? "Hiring…" : "Hire This Applicant"}</Button>
												<Button variant="outline" disabled={busy} aria-busy={busyAction === "reject" || undefined} onClick={(event) => {
													event.stopPropagation();
													void decide(application, "reject");
												}}>{busyAction === "reject" ? "Rejecting…" : "Reject"}</Button>
											</>
										)}
									</div>
									{actionErrors[application.id] && <p role="alert" className="mt-2 text-destructive">
										{actionErrors[application.id]}
									</p>}

									{/* Cover Letter - Expandable */}
										{selectedApplicant ===
											application.applicantId &&
											application.coverLetter && (
												<div className="mt-6 pt-4 border-t border-border">
													<h4 className="font-semibold text-foreground mb-2">
														Cover Letter
													</h4>
													<div className="bg-muted rounded-lg p-4">
														<p className="text-foreground whitespace-pre-wrap leading-relaxed">
															{
																application.coverLetter
															}
														</p>
													</div>

													<div className="mt-4">
														<Button
															variant="outline"
															className="rounded-full"
															onClick={(e) => {
																e.stopPropagation();
																// TODO: Implement message functionality
																console.log(
																	"Message applicant:",
																	application.applicantId
																);
															}}
															disabled={
																busy
															}
														>
															Send Message
														</Button>
													</div>
												</div>
											)}
									</CardContent>
								</Card>
							);
						})}
					</div>
				)}
			</div>
		</div>
	);
};

export default JobApplicationsPage;
