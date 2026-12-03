import { ProfileHistoryList } from "./ProfileHistoryList";
import { skipToken } from "@reduxjs/toolkit/query";
import { useGetProfilePostsPagedInfiniteQuery } from "@/features/posts/postsSlice";
import { useGetProfileCommentsPagedInfiniteQuery } from "@/features/comments/commentsSlice";
import ProfilePostCard from "../posts/ProfilePostCard";
import ProfileCommentCard from "../comments/ProfileCommentCard";

interface ProfileHistoryProps {
	profileId?: string;
	emptyMessage: string;
}

export function ProfilePostsHistory({ profileId, emptyMessage }: ProfileHistoryProps) {
	const query = useGetProfilePostsPagedInfiniteQuery(profileId ? { profileId } : skipToken);
	if (!profileId) return null;
	return <ProfileHistoryList query={query} emptyMessage={emptyMessage}
		renderItem={post => <ProfilePostCard key={post.id} post={post} />} />;
}

export function ProfileCommentsHistory({ profileId, emptyMessage }: ProfileHistoryProps) {
	const query = useGetProfileCommentsPagedInfiniteQuery(profileId ? { profileId } : skipToken);
	if (!profileId) return null;
	return <ProfileHistoryList query={query} emptyMessage={emptyMessage}
		renderItem={comment => <ProfileCommentCard key={comment.id} comment={comment} />} />;
}
