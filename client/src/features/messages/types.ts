export interface MessageResponse {
	/** The persisted message id. Absent from an API that predates message ids. */
	id?: string;
	senderId: string;
	chatId: string;
	content: string;
	isConfirmationMessage: boolean;
	createdAt: string;
}

export interface CreateMessageRequest {
	chatId: string;
	content: string;
}
