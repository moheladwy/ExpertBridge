export interface PresignedUrl {
	url: string;
	key: string;
	type: string;
	/** Every header the URL was signed with, to send verbatim (#477); absent from older APIs. */
	headers?: Record<string, string>;
}

export interface MediaObject {
	file: File;
	url?: string | null;
	type: string;
}

export interface MediaObjectResponse {
	id: string;
	name?: string | null;
	url: string;
	type: string;
}

export interface UploadMediaRequest {
	mediaList: MediaObject[];
}
