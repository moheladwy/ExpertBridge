import { Author } from "../users/types";

export interface CreateJobOfferRequest {
	title: string;
	description: string;
	budget: number;
	area: string;
	workerId: string;
}

export interface JobOfferResponse {
	id: string;
	title: string;
	description: string;
	budget: number;
	area: string;
	createdAt: string;
	author: Author;
	isAccepted?: boolean;
	isDeclined?: boolean;
	/** The project an accepted offer created (#479). */
	jobId?: string | null;
}

export interface JobResponse {
	id: string;
	title: string;
	description: string;
	chatId: string;
	actualCost: number;
	area: string;
	startedAt: string | null; // ISO string or null
	endedAt: string | null;
	isPaid: boolean;
	isCompleted: boolean;
	status: string;
	updatedAt: string | null;

	authorId: string;
	workerId: string;

	author: Author;
	worker: Author;
}
