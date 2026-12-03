export interface ProfileHistoryArgs {
	profileId: string;
	pageSize?: number;
	sortBy?: "createdAt" | "updatedAt" | "popularity";
	order?: "asc" | "desc";
}

export interface ProfileHistoryPage<T> {
	data: T[];
	pagination: {
		currentPage: number;
		pageSize: number;
		totalItems: number;
		totalPages: number;
		hasNextPage: boolean;
		hasPreviousPage: boolean;
	};
}

export const profileHistoryQuery = (
	kind: "posts" | "comments",
	{ profileId, pageSize = 20, sortBy = "createdAt", order = "desc" }: ProfileHistoryArgs,
	page: number,
) => ({
	url: `/profiles/${profileId}/${kind}/paged`,
	params: { page, pageSize, sortBy, order },
});

export const nextProfileHistoryPage = <T>(lastPage: ProfileHistoryPage<T>) =>
	lastPage.pagination.hasNextPage
		? lastPage.pagination.currentPage + 1
		: undefined;

export const profileHistoryTags = (kind: "posts" | "comments", profileId: string) => [
	{ type: "ProfileHistory" as const, id: `${kind}/${profileId}` },
];

/** Preserve server order while suppressing overlap from changing offset pages. */
export const flattenProfileHistory = <T extends { id: string }>(pages?: ProfileHistoryPage<T>[]): T[] => {
	const seen = new Set<string>();
	return (pages ?? []).flatMap(page => page.data.filter(item => {
		if (seen.has(item.id)) return false;
		seen.add(item.id);
		return true;
	}));
};
