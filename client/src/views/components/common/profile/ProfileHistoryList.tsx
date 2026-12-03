import { ReactNode } from "react";
import { flattenProfileHistory, ProfileHistoryPage } from "@/features/profiles/profileHistory";
import { Button } from "@/views/components/ui/button";
import { Skeleton } from "@/views/components/ui/skeleton";

interface HistoryQuery<T> {
	currentData?: { pages: ProfileHistoryPage<T>[] };
	isFetching: boolean;
	isError: boolean;
	isFetchNextPageError?: boolean;
	hasNextPage: boolean;
	fetchNextPage: () => unknown;
	refetch: () => unknown;
}

export function ProfileHistoryList<T extends { id: string }>({
	query, emptyMessage, renderItem,
}: {
	query: HistoryQuery<T>;
	emptyMessage: string;
	renderItem: (item: T) => ReactNode;
}) {
	const items = flattenProfileHistory(query.currentData?.pages);
	return (
		<div className="space-y-4" aria-busy={query.isFetching}>
			{items.map(renderItem)}
			{!query.currentData && query.isFetching && (
				<div role="status" aria-label="Loading history" className="space-y-4">
					{[1, 2, 3].map(id => <Skeleton key={id} className="h-24 w-full rounded-lg" />)}
				</div>
			)}
			{query.currentData && !items.length && !query.isError && (
				<div className="text-center py-8 text-muted-foreground">{emptyMessage}</div>
			)}
			{query.isError && (
				<div role="alert" className="text-center py-4 space-y-2">
					<p>{query.isFetchNextPageError ? "Could not load more history." : "Could not load history."}</p>
					<Button variant="outline" disabled={query.isFetching} onClick={() => {
						if (query.isFetchNextPageError) query.fetchNextPage();
						else query.refetch();
					}}>
						{query.isFetching ? "Retrying…" : "Retry"}
					</Button>
				</div>
			)}
			{query.hasNextPage && !query.isError && (
				<div className="text-center">
					<Button variant="outline" disabled={query.isFetching} onClick={() => query.fetchNextPage()}>
						{query.isFetching ? "Loading…" : "Load More"}
					</Button>
				</div>
			)}
		</div>
	);
}
