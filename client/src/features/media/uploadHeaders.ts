import type { PresignedUrl } from "./types";

export interface UploadMetadata {
	name: string;
	size: number | string;
	type: string;
	extension: string;
}

// The values the API signed before it returned them (#477): AwsS3__CacheControl and the 150 MiB limit.
const deployedCacheControl = "public,max-age=31536000";
const deployedMaxSize = "157286400";

/**
 * Headers for the presigned PUT. The API returns every signed header value with the URL (#477), and
 * those are sent verbatim; an older API without them gets the values it used to sign.
 */
export function presignedPutHeaders(presigned: PresignedUrl, metadata: UploadMetadata): Record<string, string> {
	if (presigned.headers && Object.keys(presigned.headers).length > 0) {
		return { ...presigned.headers };
	}

	return {
		"x-amz-meta-file-name": metadata.name,
		"x-amz-meta-file-size": String(metadata.size),
		"x-amz-meta-file-type": metadata.type,
		"x-amz-meta-file-extension": metadata.extension,
		"x-amz-meta-file-key": presigned.key,
		"x-amz-meta-cache-control": deployedCacheControl,
		"x-amz-meta-max-size": deployedMaxSize,
		"Cache-Control": deployedCacheControl,
	};
}
