import { useDeletePostMutation } from "@/features/posts/postsSlice";
import { Link, useNavigate } from "react-router-dom";
import {
	MessageCircle,
	Ellipsis,
	Link2,
	Edit as EditIcon,
	Trash2,
} from "lucide-react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/views/components/ui/dropdown-menu";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/views/components/ui/alert-dialog";
import toast from "react-hot-toast";
import { ownerDeleteErrorMessage } from "@/lib/util/ownerDeleteError";
import { useEffect, useMemo, useState } from "react";
import PostVoteButtons from "./PostVoteButtons";
import defaultProfile from "../../../../assets/Profile-pic/ProfilePic.svg";
import MediaCarousel from "../media/MediaCarousel";
import PostTimeStamp from "./PostTimeStamp";
import { Post } from "@/features/posts/types";
import PostingTags from "../tags/PostingTags";

interface PostCardProps {
	post: Post;
	currUserId?: string | null;
}

const PostCard: React.FC<PostCardProps> = ({ post, currUserId }) => {
	const navigate = useNavigate();
	const memoizedPost = useMemo(() => post, [post]);

	const currentUserId = useMemo(() => currUserId, [currUserId]);

	const [deletePost, deleteResult] = useDeletePostMutation();
	// conferm delete dialog
	const [showDeleteDialog, setShowDeleteDialog] = useState(false);

	useEffect(() => {
		if (deleteResult.isSuccess) {
			toast.success("Your post was deleted successfully.");
		}
		if (deleteResult.isError) {
			toast.error(ownerDeleteErrorMessage(deleteResult.error, "An error occurred while deleting your post."));
			console.log(deleteResult.error);
		}
	}, [deleteResult.isSuccess, deleteResult.isError, deleteResult.error]);

	if (!memoizedPost || !memoizedPost.author) return null;

	const totalCommentsNumber = memoizedPost.comments;

	const handleCopyLink = () => {
		const postUrl = `${window.location.origin}/feed/${memoizedPost.id}`;
		navigator.clipboard
			.writeText(postUrl)
			.then(() => {
				toast.success("Link copied successfully");
			})
			.catch(() => {
				toast.error("Failed to copy link");
			});
	};

	const handleDeletePost = async () => {
		await deletePost({ postId: memoizedPost.id, authorId: memoizedPost.author.id });
	};

	return (
		<>
			<div className="flex flex-col gap-3 bg-card shadow-md rounded-lg p-4 border border-border">
				{/* Author Info */}
				<div className="flex items-center space-x-3">
					<Link to={`/profile/${memoizedPost.author.id}`}>
						{memoizedPost.author.profilePictureUrl ? (
							<img
								src={memoizedPost.author.profilePictureUrl}
								width={40}
								height={40}
								className="rounded-full"
							/>
						) : (
							<img
								src={defaultProfile}
								width={40}
								height={40}
								className="rounded-full"
							/>
						)}
					</Link>
					<div className="flex w-full justify-between">
						<div>
							<Link to={`/profile/${memoizedPost.author.id}`}>
								{/* Name */}
								<span className="text-md font-semibold text-card-foreground block">
									{memoizedPost.author.firstName +
										" " +
										memoizedPost.author.lastName}
								</span>
							</Link>
							<PostTimeStamp
								createdAt={memoizedPost.createdAt}
								lastModified={memoizedPost.lastModified}
							/>
						</div>

						{/* More */}
						<DropdownMenu>
							<DropdownMenuTrigger>
								<Ellipsis className="text-muted-foreground hover:text-card-foreground hover:cursor-pointer" />
							</DropdownMenuTrigger>
							<DropdownMenuContent>
								<DropdownMenuItem>
									<div
										className="flex items-center text-card-foreground justify-center gap-2 cursor-pointer"
										onClick={handleCopyLink}
									>
										<Link2 className="w-5" />
										<h6>Copy link</h6>
									</div>
								</DropdownMenuItem>
								{memoizedPost.author.id === currentUserId && (
									<>
										{/* Edit */}
										<DropdownMenuItem>
											<div
												className="flex items-center text-card-foreground justify-center gap-2 cursor-pointer"
												onClick={() =>
													navigate(
														`/posts/${memoizedPost.id}/edit`
													)
												}
											>
												<EditIcon className="w-5" />
												<h6>Edit post</h6>
											</div>
										</DropdownMenuItem>
										{/* Delete */}
										<DropdownMenuItem
											onClick={() =>
												setShowDeleteDialog(true)
											}
										>
											<div className="flex items-center justify-center gap-2 cursor-pointer text-destructive">
												<Trash2 className="w-5" />
												<h6>Delete post</h6>
											</div>
										</DropdownMenuItem>
									</>
								)}
							</DropdownMenuContent>
						</DropdownMenu>

						{/* Delete confermation dialog */}
						<AlertDialog
							open={showDeleteDialog}
							onOpenChange={setShowDeleteDialog}
						>
							<AlertDialogContent>
								<AlertDialogHeader>
									<AlertDialogTitle>
										Are you absolutely sure?
									</AlertDialogTitle>
									<AlertDialogDescription>
										This action cannot be undone. This will
										permanently delete your question.
									</AlertDialogDescription>
								</AlertDialogHeader>
								<AlertDialogFooter>
									<AlertDialogCancel className="rounded-full">
										Cancel
									</AlertDialogCancel>
									<AlertDialogAction
										onClick={() => {
											handleDeletePost();
											setShowDeleteDialog(false);
										}}
										className="bg-destructive hover:bg-destructive/90 rounded-full"
									>
										Delete
									</AlertDialogAction>
								</AlertDialogFooter>
							</AlertDialogContent>
						</AlertDialog>
					</div>
				</div>

				{/* Post Title */}
				<Link to={`/feed/${memoizedPost.id}`}>
					<div className="wrap-break-word">
						<h2
							className="text-lg font-bold text-card-foreground whitespace-pre-wrap"
							dir="auto"
						>
							{memoizedPost.title}
						</h2>
					</div>

					{/* Post Content */}
					<div className="wrap-break-word">
						<p
							className="text-muted-foreground whitespace-pre-wrap"
							dir="auto"
						>
							{memoizedPost.content.substring(0, 100)}...
						</p>
					</div>
				</Link>

				{/* Media */}
				<MediaCarousel medias={memoizedPost.medias} />

				{/* Post Metadata */}
				{/* Tags */}
				<PostingTags
					tags={memoizedPost.tags}
					language={memoizedPost.language}
				/>

				{/* Interactions */}
				<div className="flex justify-between items-center">
					<div className="flex gap-2 items-center">
						{/* Votes */}
						<PostVoteButtons post={memoizedPost} />

						{/* Comments */}
						<Link to={`/feed/${memoizedPost.id}`}>
							<div className="flex items-center gap-2 rounded-full p-1 px-2 hover:bg-accent hover:cursor-pointer">
								<MessageCircle className="text-muted-foreground" />
								<div className="text-muted-foreground text-md font-bold">
									{totalCommentsNumber}
								</div>
							</div>
						</Link>
					</div>
				</div>
			</div>
		</>
	);
};

export default PostCard;
