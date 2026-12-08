import { useAppSelector } from "@/app/hooks";
import {
	selectPostById,
	useDeletePostMutation,
} from "@/features/posts/postsSlice";
import { useNavigate, useParams } from "react-router-dom";
import { Navigate } from "react-router-dom";
import FullPostWithComments from "../../components/common/posts/FullPostWithComments";
import { useEffect } from "react";
import toast from "react-hot-toast";
import { ownerDeleteErrorMessage } from "@/lib/util/ownerDeleteError";
import { Skeleton } from "@/views/components/ui/skeleton";

const PostFromFeedPage: React.FC = () => {
	const { postId } = useParams();

	const post = useAppSelector((state) => selectPostById(state, postId!));

	const navigate = useNavigate();
	const [deletePost, deleteResult] = useDeletePostMutation();

	useEffect(() => {
		if (deleteResult.isSuccess) {
			toast.success("Your post was deleted successfully.");
			navigate("/home");
		}
		if (deleteResult.isError) {
			toast.error(ownerDeleteErrorMessage(deleteResult.error, "An error occurred while deleting your post."));
			console.log(deleteResult.error);
		}
	}, [
		deleteResult.isSuccess,
		deleteResult.isError,
		deleteResult.error,
		navigate,
	]);

	if (!post) {
		return <Navigate to={`/posts/${postId}`} />;
	}

	// Loading skeleton while checking if post exists in state
	if (!post && !deleteResult.isSuccess) {
		// We'll show a quick loading skeleton before redirecting
		return (
			<div className="w-full flex justify-center">
				<div className="w-2/5 mx-auto p-4 gap-5 max-xl:w-3/5 max-lg:w-4/5 max-sm:w-full">
					<div className="flex flex-col gap-3 bg-card rounded-xl p-6 border border-border shadow-lg">
						{/* Post Header Skeleton */}
						<div className="flex items-center justify-between pb-3 border-b border-border">
							<Skeleton className="h-8 w-8 rounded-full" />
							<Skeleton className="h-8 w-8 rounded-full" />
						</div>

						{/* Author Info Skeleton */}
						<div className="flex items-center space-x-3">
							<Skeleton className="h-10 w-10 rounded-full" />
							<div className="space-y-2">
								<Skeleton className="h-4 w-32" />
								<Skeleton className="h-3 w-20" />
							</div>
						</div>

						{/* Post Content Skeleton */}
						<Skeleton className="h-6 w-3/4 mt-2" />
						<div className="space-y-2">
							<Skeleton className="h-4 w-full" />
							<Skeleton className="h-4 w-full" />
							<Skeleton className="h-4 w-4/5" />
						</div>

						{/* Media Skeleton */}
						<Skeleton className="h-72 w-full rounded-xl mt-2" />
					</div>
				</div>
			</div>
		);
	}
	return <FullPostWithComments post={post} deletePost={deletePost} />;
};

export default PostFromFeedPage;
