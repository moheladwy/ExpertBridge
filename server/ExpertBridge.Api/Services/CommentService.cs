using ExpertBridge.Application.Services;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Contract.Queries;
using ExpertBridge.Contract.Requests.CreateComment;
using ExpertBridge.Contract.Requests.EditComment;
using ExpertBridge.Contract.Requests.MediaObject;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.CommentVotes;
using ExpertBridge.Core.Entities.Media.CommentMedia;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Notifications;
using FluentValidation;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using BadHttpRequestException = ExpertBridge.Core.Exceptions.BadHttpRequestException;

namespace ExpertBridge.Api.Services;

/// <summary>
///     Provides comprehensive comment management for posts and job postings with support for nested replies,
///     media attachments, voting, and content moderation.
/// </summary>
/// <remarks>
///     This service manages the complete lifecycle of comments in the ExpertBridge social engagement system,
///     including creation with media, retrieval with various filters, editing with authorization, voting mechanics,
///     and deletion with cascade handling.
///     **Core Features:**
///     - Nested comment threads (replies via ParentCommentId)
///     - Multi-media attachment support (images, videos)
///     - Upvote/downvote with toggle logic
///     - Tag inheritance from parent posts for interest tracking
///     - Content moderation pipeline integration
///     - Real-time notifications via SignalR
///     - Authorization checks for edit/delete
///     **Comment Architecture:**
///     <code>
/// Post/JobPosting
///     ↓
/// Comment (level 1)
///     ↓
/// Comment (level 2 - reply via ParentCommentId)
///     ↓
/// Comment (level 3 - nested reply)
/// </code>
///     **Tag Inheritance Flow:**
///     <code>
/// Post has tags: ["csharp", "azure"]
///     ↓
/// User creates comment on post
///     ↓
/// Post tags added to commenter's UserInterests
///     ↓
/// UserInterestsUpdatedMessage published
///     ↓
/// Commenter's embedding vector updated
///     ↓
/// Personalized recommendations improved
/// </code>
///     **Voting System:**
///     Toggle behavior prevents spam and allows vote changes:
///     <code>
/// User upvotes → CommentVote created (IsUpvote=true)
/// User upvotes again → CommentVote deleted (vote removed)
/// User downvotes → CommentVote updated (IsUpvote=false)
/// User downvotes again → CommentVote deleted (vote removed)
/// </code>
///     **Content Moderation:**
///     After comment creation, DetectInappropriateCommentMessage published:
///     - Background worker analyzes content with AI
///     - Flags inappropriate comments
///     - Sends notifications to moderators
///     - Potential auto-hide based on toxicity score
///     **Media Handling:**
///     - Supports multiple attachments per comment
///     - S3 storage with presigned URLs
///     - Media grant activation (15-day expiration)
///     - Filenames sanitized
///     - Processed via MediaAttachmentService
///     **Notification Integration:**
///     Automatic notifications sent for:
///     - New comment on user's post (to post author)
///     - Reply to user's comment (to parent comment author)
///     - Upvote on user's comment (to comment author)
///     - Real-time delivery via SignalR
///     **Authorization Rules:**
///     - Edit: Only comment author can edit their own comments
///     - Delete: Only comment author can delete their own comments
///     - Vote: Users cannot vote on their own comments
///     - View: Public (all comments visible to all users)
///     **Query Patterns:**
///     - GetCommentAsync: Single comment with author, media, vote counts
///     - GetCommentsByPostAsync: All comments for a post (ordered by creation)
///     - GetCommentsByJobAsync: All comments for a job posting
///     - GetCommentsByProfileAsync: User's comment history across all content
///     **Performance Optimization:**
///     - Eager loading: Include(Author).Include(CommentMedia)
///     - AsNoTracking for read-only queries
///     - Selective projection to CommentResponse DTOs
///     - Vote count aggregation in query
///     **Use Cases:**
///     - Threaded discussions on posts
///     - Job posting Q&A
///     - Expert feedback and advice
///     - Community engagement tracking
///     - Content moderation workflow
///     - User reputation building (via comment quality)
///     Registered as scoped service for per-request lifetime and DbContext transaction management.
/// </remarks>
public sealed class CommentService
{
    private readonly IValidator<CreateCommentRequest> _createCommentValidator;
    private readonly ExpertBridgeDbContext _dbContext;
    private readonly IValidator<EditCommentRequest> _editCommentValidator;
    private readonly ILogger<CommentService> _logger;
    private readonly MediaAttachmentService _mediaService;
    private readonly NotificationFacade _notificationFacade;
    private readonly IPublishEndpoint _publishEndpoint;
    private readonly TaggingService _taggingService;

    public CommentService(
        ExpertBridgeDbContext dbContext,
        MediaAttachmentService mediaService,
        NotificationFacade notificationFacade,
        TaggingService taggingService,
        ILogger<CommentService> logger,
        IPublishEndpoint publishEndpoint,
        IValidator<CreateCommentRequest> createCommentValidator,
        IValidator<EditCommentRequest> editCommentValidator)
    {
        _dbContext = dbContext;
        _mediaService = mediaService;
        _notificationFacade = notificationFacade;
        _taggingService = taggingService;
        _logger = logger;
        _publishEndpoint = publishEndpoint;
        _createCommentValidator = createCommentValidator;
        _editCommentValidator = editCommentValidator;
    }

    /// <summary>
    ///     Creates a new comment on a post or job posting with optional media attachments and nested reply support.
    /// </summary>
    /// <param name="request">The comment creation request containing content, target post/job, parent comment, and media.</param>
    /// <param name="authorProfile">The authenticated user profile creating the comment.</param>
    /// <returns>A task containing the created comment with populated metadata.</returns>
    /// <exception cref="ArgumentNullException">Thrown when request is null.</exception>
    /// <exception cref="ArgumentException">Thrown when Content is null or empty.</exception>
    /// <exception cref="PostNotFoundException">Thrown when neither PostId nor JobPostingId resolves to an existing entity.</exception>
    /// <exception cref="CommentNotFoundException">Thrown when ParentCommentId doesn't resolve to an existing comment.</exception>
    /// <exception cref="BadHttpRequestException">
    ///     Thrown when the parent comment belongs to a different post or job posting than the request.
    /// </exception>
    /// <remarks>
    ///     **Complete Creation Workflow:**
    ///     **1. Target Validation:**
    ///     - Validates that either Post (PostId) OR JobPosting (JobPostingId) exists
    ///     - Comments must target exactly one entity type
    ///     - Eagerly loads tags from target (PostTags/JobPostingTags) for inheritance
    ///     **2. Parent Comment Validation (Optional):**
    ///     - If ParentCommentId provided, validates parent comment exists
    ///     - Enables nested comment threads (replies)
    ///     - Throws CommentNotFoundException if parent not found
    ///     **3. Comment Entity Creation:**
    ///     - Creates Comment with trimmed content
    ///     - Associates with author profile
    ///     - Links to target (Post/JobPosting)
    ///     - Links to parent comment (if reply)
    ///     **4. Media Attachment Processing:**
    ///     If media provided:
    ///     - Iterates MediaObjectRequest collection
    ///     - Creates CommentMedia entities
    ///     - Processes via MediaAttachmentService
    ///     - S3 grant activation for upload
    ///     - Sanitized filenames
    ///     **5. Tag Inheritance:**
    ///     - Extracts tags from parent Post/JobPosting
    ///     - Adds tags to commenter's UserInterests
    ///     - Publishes UserInterestsUpdatedMessage
    ///     - Updates commenter's embedding for recommendations
    ///     **6. Content Moderation:**
    ///     - Publishes DetectInappropriateCommentMessage
    ///     - Background worker analyzes with AI
    ///     - Flags inappropriate content
    ///     - Sends moderation notifications
    ///     **7. Notifications:**
    ///     Sends real-time notifications to:
    ///     - Post author (new comment on their post)
    ///     - Parent comment author (reply to their comment)
    ///     - Via SignalR for instant delivery
    ///     **8. Response Projection:**
    ///     - Re-queries comment with full navigation properties
    ///     - Projects to CommentResponse DTO
    ///     - Includes author, media, vote counts
    ///     **Example Usage:**
    ///     <code>
    /// // Top-level comment on post
    /// var request = new CreateCommentRequest {
    ///     PostId = "post123",
    ///     Content = "Great article on Azure!",
    ///     Media = new List&lt;MediaObjectRequest&gt; {
    ///         new() { FileName = "screenshot.png", ContentType = "image/png" }
    ///     }
    /// };
    /// var comment = await commentService.CreateCommentAsync(request, currentProfile);
    ///
    /// // Nested reply to existing comment
    /// var replyRequest = new CreateCommentRequest {
    ///     PostId = "post123",
    ///     ParentCommentId = "comment456",
    ///     Content = "I agree with your point about scaling."
    /// };
    /// var reply = await commentService.CreateCommentAsync(replyRequest, currentProfile);
    /// </code>
    ///     **Tag Inheritance Example:**
    ///     <code>
    /// Post has tags: ["csharp", "azure", "devops"]
    ///     ↓
    /// User comments on post
    ///     ↓
    /// User's UserInterests updated: [...existing..., "csharp", "azure", "devops"]
    ///     ↓
    /// User's embedding regenerated
    ///     ↓
    /// More C#/Azure/DevOps content recommended to user
    /// </code>
    ///     **Media Upload Flow:**
    ///     <code>
    /// Client requests comment creation
    ///     ↓
    /// CommentMedia records created
    ///     ↓
    /// S3 grants activated (15-day expiration)
    ///     ↓
    /// Client uploads to presigned S3 URLs
    ///     ↓
    /// Media accessible via FileName + ContentType
    /// </code>
    ///     **Notification Delivery:**
    ///     - Instant: SignalR hub broadcasts to connected clients
    ///     - Persistent: Database Notification records for later retrieval
    ///     - Push: Mobile/web push notifications (future)
    ///     **Performance:**
    ///     - Single database transaction for all entities
    ///     - Bulk media processing
    ///     - Async notification delivery
    ///     - Background content moderation
    ///     **Error Handling:**
    ///     - Invalid PostId/JobPostingId: PostNotFoundException
    ///     - Invalid ParentCommentId: CommentNotFoundException
    ///     - Null request: ArgumentNullException
    ///     - Empty content: ArgumentException
    ///     This is the primary entry point for all comment creation in the platform.
    /// </remarks>
    public async Task<CommentResponse> CreateCommentAsync(
        CreateCommentRequest request,
        Profile authorProfile)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(authorProfile);

        // Validate request using FluentValidation
        var validationResult = await _createCommentValidator.ValidateAsync(request);
        if (!validationResult.IsValid)
        {
            throw new ValidationException(validationResult.Errors);
        }

        if ((request.PostId is null) == (request.JobPostingId is null))
        {
            throw new BadHttpRequestException("Select exactly one post or job posting for the comment.");
        }

        var (comment, post, jobPosting, parent) = await ContentVisibilityLocks.CommitAsync(_dbContext, async () =>
        {
            var threadExists = request.PostId is not null
                ? await _dbContext.PublicPosts().AnyAsync(p => p.Id == request.PostId)
                : await _dbContext.PublicJobPostings().AnyAsync(j => j.Id == request.JobPostingId);
            if (!threadExists)
                throw new PostNotFoundException("The post or job posting for the comment was not found.");

            ContentVisibilityLocks.CommentState? parent = null;
            if (request.ParentCommentId is { } parentId)
            {
                parent = await ContentVisibilityLocks.LockPublicCommentAsync(_dbContext, parentId)
                    ?? throw new CommentNotFoundException($"Parent comment with id={parentId} was not found.");
                if (parent.PostId != request.PostId || parent.JobPostingId != request.JobPostingId)
                    throw new BadHttpRequestException($"Parent comment with id={parentId} belongs to a different post or job posting.");
            }
            else if (!await ContentVisibilityLocks.LockPublicThreadAsync(_dbContext, request.PostId, request.JobPostingId))
            {
                throw new PostNotFoundException("The post or job posting for the comment was not found.");
            }

            if (!await ContentVisibilityLocks.LockPublicAuthorAsync(_dbContext, authorProfile.Id))
                throw new UnauthorizedException("The comment author is unavailable.");

            var post = request.PostId is null ? null : await _dbContext.PublicPosts()
                .Include(p => p.PostTags).ThenInclude(pt => pt.Tag).SingleAsync(p => p.Id == request.PostId);
            var job = request.JobPostingId is null ? null : await _dbContext.PublicJobPostings()
                .Include(p => p.JobPostingTags).ThenInclude(jt => jt.Tag).SingleAsync(j => j.Id == request.JobPostingId);
            var comment = new Comment
            {
                AuthorId = authorProfile.Id, Content = request.Content.Trim(), ParentCommentId = request.ParentCommentId,
                PostId = request.PostId, JobPostingId = request.JobPostingId
            };
            _dbContext.Comments.Add(comment);

            if (request.Media?.Count > 0)
            {
                comment.Medias = await _mediaService.ProcessAndAttachMediaAsync(request.Media, comment,
                    (media, target) => new CommentMedia
                    {
                        Comment = target, Name = _mediaService.SanitizeMediaName(target.Content),
                        Type = media.Type, Key = media.Key
                    }, _dbContext);
            }
            await _dbContext.SaveChangesAsync();
            return (comment, post, job, parent);
        });
        var moderation = new DetectInappropriateCommentMessage
        {
            CommentId = comment.Id,
            ModerationGeneration = comment.ModerationGeneration,
            ModerationExpiresAt = DateTimeOffset.UtcNow + AuditedModerationWork.Lifetime
        };

        if (post is not null)
            await _taggingService.AddTagsToUserProfileAsync(authorProfile.Id, post.PostTags.Select(pt => pt.Tag));
        else if (jobPosting is not null)
            await _taggingService.AddTagsToUserProfileAsync(authorProfile.Id, jobPosting.JobPostingTags.Select(jt => jt.Tag));
        await _publishEndpoint.Publish(moderation);

        var notFound = $"Comment with id={comment.Id} was not found after creation.";
        var current = await GetCommentAsync(comment.Id, authorProfile.Id) ?? throw new CommentNotFoundException(notFound);
        // The notification model is detached; never assign detached public-query graphs to the tracked insert.
        await _notificationFacade.NotifyNewCommentAsync(new Comment
        {
            Id = comment.Id, Content = current.Content, AuthorId = authorProfile.Id, Author = authorProfile,
            PostId = comment.PostId, Post = post, JobPostingId = comment.JobPostingId, JobPosting = jobPosting,
            ParentComment = parent is null ? null : new Comment { Content = string.Empty, AuthorId = parent.AuthorId }
        });
        return await GetCommentAsync(comment.Id, authorProfile.Id)
            ?? throw new CommentNotFoundException(notFound);
    }

    /// <summary>
    ///     Retrieves a single comment by ID with full metadata including author, media, and vote counts.
    /// </summary>
    /// <param name="commentId">The unique identifier of the comment to retrieve.</param>
    /// <param name="userProfileId">
    ///     Optional profile ID of the requesting user to determine their vote status on this comment.
    ///     If null, vote status will be null in the response.
    /// </param>
    /// <returns>
    ///     A task containing the comment response with all metadata, or null if the comment doesn't exist.
    /// </returns>
    /// <remarks>
    ///     **Query Optimizations:**
    ///     - Uses FullyPopulatedCommentQuery extension for eager loading
    ///     - Loads: Author, CommentMedia, CommentVotes
    ///     - AsNoTracking for read-only performance
    ///     - Projects to CommentResponse DTO
    ///     **Response Data:**
    ///     - Comment content and metadata
    ///     - Author profile (name, avatar)
    ///     - Attached media (URLs, types)
    ///     - Vote counts (upvotes, downvotes)
    ///     - Current user's vote status (if userProfileId provided)
    ///     **Example Usage:**
    ///     <code>
    /// // Anonymous user viewing comment
    /// var comment = await commentService.GetCommentAsync("comment123", null);
    ///
    /// // Authenticated user viewing comment (includes their vote status)
    /// var comment = await commentService.GetCommentAsync("comment123", currentUser.ProfileId);
    /// if (comment.CurrentUserVote == VoteType.Upvote) {
    ///     // User has upvoted this comment
    /// }
    /// </code>
    ///     Returns null if comment not found (no exception thrown).
    /// </remarks>
    public async Task<CommentResponse?> GetCommentAsync(string commentId, string? userProfileId)
    {
        ArgumentException.ThrowIfNullOrEmpty(commentId);

        // Keep the single-comment DTO's immediate replies, but project only eligible rows in one snapshot.
        var visible = await _dbContext.PublicComments()
            .Where(c => c.Id == commentId || c.ParentCommentId == commentId)
            .SelectFlatCommentResponse(userProfileId)
            .ToListAsync();

        var comment = visible.SingleOrDefault(c => c.Id == commentId);
        return comment is null ? null : comment with
        {
            Replies = visible.Where(c => c.ParentCommentId == commentId)
                .OrderBy(c => c.CreatedAt).ThenBy(c => c.Id, StringComparer.Ordinal).ToList()
        };
    }

    /// <summary>
    ///     Retrieves all comments for a specific post, ordered chronologically.
    /// </summary>
    /// <param name="postId">The unique identifier of the post whose comments to retrieve.</param>
    /// <param name="userProfileId">
    ///     Optional profile ID of the requesting user to determine their vote status on each comment.
    /// </param>
    /// <returns>A task containing a list of comment responses with full metadata.</returns>
    /// <exception cref="PostNotFoundException">Thrown when the post doesn't exist.</exception>
    /// <remarks>
    ///     **Post Validation:**
    ///     Throws PostNotFoundException if postId invalid, preventing queries on non-existent posts.
    ///     **Query Characteristics:**
    ///     - Filters by PostId
    ///     - Eager loads: Author, CommentMedia, CommentVotes
    ///     - Orders by CreatedAt ascending (oldest first)
    ///     - Projects to CommentResponse DTOs
    ///     - AsNoTracking for performance
    ///     **Comment Threading:**
    ///     Returns the top-level comments, each carrying all of its descendant replies (at any depth) as one flat
    ///     list ordered by CreatedAt. Every reply keeps its real ParentCommentId.
    ///     **Example Usage:**
    ///     <code>
    /// var comments = await commentService.GetCommentsByPostAsync("post123", currentUser.ProfileId);
    ///
    /// // Build comment tree client-side
    /// var topLevel = comments.Where(c => c.ParentCommentId == null);
    /// foreach (var comment in topLevel) {
    ///     var replies = comments.Where(c => c.ParentCommentId == comment.Id);
    ///     // Render comment with nested replies
    /// }
    /// </code>
    ///     Useful for displaying all discussion on a post, including nested reply threads.
    /// </remarks>
    public async Task<List<CommentResponse>> GetCommentsByPostAsync(string postId, string? userProfileId)
    {
        ArgumentException.ThrowIfNullOrEmpty(postId);

        // Check if post exists - this is good practice to ensure valid foreign key
        var postExists = await _dbContext.PublicPosts().AnyAsync(p => p.Id == postId);
        if (!postExists)
        {
            throw new PostNotFoundException($"Post with id={postId} was not found for retrieving comments.");
        }

        // Load every comment of the post (top-level and replies at any depth) in one flat projection, then group
        // the replies under their top-level comment in memory. See CommentQueries.SelectFlatCommentResponse for
        // why this avoids issue #410, and BuildCommentTree for why the response is kept two levels deep.
        var comments = await _dbContext.PublicComments()
            .Where(c => c.PostId == postId)
            .SelectFlatCommentResponse(userProfileId)
            .ToListAsync();

        return comments.BuildCommentTree();
    }

    /// <summary>
    ///     Retrieves all comments for a specific job posting, ordered chronologically.
    /// </summary>
    /// <param name="jobPostingId">The unique identifier of the job posting whose comments to retrieve.</param>
    /// <param name="userProfileId">
    ///     Optional profile ID of the requesting user to determine their vote status on each comment.
    /// </param>
    /// <returns>A task containing a list of comment responses with full metadata.</returns>
    /// <exception cref="JobPostingNotFoundException">Thrown when the job posting doesn't exist.</exception>
    /// <remarks>
    ///     **Job Posting Validation:**
    ///     Throws JobPostingNotFoundException if jobPostingId invalid.
    ///     **Use Cases:**
    ///     - Job posting Q&A section
    ///     - Clarification questions from contractors
    ///     - Client responses to questions
    ///     - Pre-application discussions
    ///     **Query Characteristics:**
    ///     - Filters by JobPostingId
    ///     - Eager loads: Author, CommentMedia, CommentVotes
    ///     - Orders by CreatedAt ascending
    ///     - Projects to CommentResponse DTOs
    ///     **Example:**
    ///     <code>
    /// // Display Q&A section on job posting page
    /// var comments = await commentService.GetCommentsByJobAsync(jobId, currentUser.ProfileId);
    /// foreach (var comment in comments) {
    ///     // Render question/answer
    /// }
    /// </code>
    ///     Identical behavior to GetCommentsByPostAsync but targets job postings.
    /// </remarks>
    public async Task<List<CommentResponse>> GetCommentsByJobAsync(string jobPostingId, string? userProfileId)
    {
        ArgumentException.ThrowIfNullOrEmpty(jobPostingId);

        // Check if post exists - this is good practice to ensure valid foreign key
        var jobExists = await _dbContext.PublicJobPostings().AnyAsync(p => p.Id == jobPostingId);
        if (!jobExists)
        {
            throw new PostNotFoundException(
                $"JobPosting with id={jobPostingId} was not found for retrieving comments.");
        }

        // Same flat projection + in-memory grouping as GetCommentsByPostAsync.
        var comments = await _dbContext.PublicComments()
            .Where(c => c.JobPostingId == jobPostingId)
            .SelectFlatCommentResponse(userProfileId)
            .ToListAsync();

        return comments.BuildCommentTree();
    }

    /// <summary>
    ///     Retrieves all comments authored by a specific user profile across all posts and job postings.
    /// </summary>
    /// <param name="profileId">The unique identifier of the profile whose comments to retrieve.</param>
    /// <param name="userProfileId">
    ///     Optional profile ID of the requesting user to determine their vote status on each comment.
    /// </param>
    /// <returns>A task containing a list of comment responses with full metadata.</returns>
    /// <exception cref="ProfileNotFoundException">Thrown when the profile doesn't exist.</exception>
    /// <remarks>
    ///     **Profile Validation:**
    ///     Throws ProfileNotFoundException if profileId invalid.
    ///     **Use Cases:**
    ///     - User profile page showing comment history
    ///     - Activity feed
    ///     - Reputation tracking
    ///     - Content moderation review
    ///     - User engagement analytics
    ///     **Query Characteristics:**
    ///     - Filters by AuthorId
    ///     - Eager loads: Author, CommentMedia, CommentVotes
    ///     - Orders by CreatedAt descending (most recent first)
    ///     - Projects to CommentResponse DTOs
    ///     - Includes comments on both posts AND job postings
    ///     **Example Usage:**
    ///     <code>
    /// // Display user's comment history on profile page
    /// var userComments = await commentService.GetCommentsByProfileAsync(
    ///     profileId,
    ///     currentUser.ProfileId
    /// );
    ///
    /// // Show statistics
    /// var totalComments = userComments.Count;
    /// var totalUpvotes = userComments.Sum(c => c.UpvotesCount);
    /// var avgScore = totalUpvotes / (double)totalComments;
    /// </code>
    ///     **Privacy:**
    ///     Returns only effectively public top-level comments and their visible immediate replies.
    ///     Useful for tracking user engagement and building reputation scores.
    /// </remarks>
    public async Task<List<CommentResponse>> GetCommentsByProfileAsync(string profileId, string? userProfileId)
    {
        ArgumentException.ThrowIfNullOrEmpty(profileId);

        // Check if profile exists
        var profileExists = await _dbContext.PublicProfiles().AnyAsync(p => p.Id == profileId);
        if (!profileExists)
        {
            throw new UserNotFoundException($"Profile with id={profileId} was not found for retrieving comments.");
        }

        var visible = _dbContext.PublicComments();
        var roots = visible.Where(c => c.AuthorId == profileId && c.ParentCommentId == null);
        var comments = await visible
            .Where(c => (c.AuthorId == profileId && c.ParentCommentId == null) ||
                roots.Any(root => root.Id == c.ParentCommentId))
            .SelectFlatCommentResponse(userProfileId)
            .ToListAsync();

        return comments.BuildCommentTree();
    }

    /// <summary>
    ///     Edits an existing comment's content with authorization checks and content moderation.
    /// </summary>
    /// <param name="commentId">The unique identifier of the comment to edit.</param>
    /// <param name="request">The edit request containing the new content.</param>
    /// <param name="editorProfile">The authenticated user profile attempting the edit.</param>
    /// <returns>
    ///     A task containing the updated comment response, or null if comment not found after edit.
    /// </returns>
    /// <exception cref="ArgumentNullException">Thrown when request or editorProfile is null.</exception>
    /// <exception cref="ArgumentException">Thrown when commentId is null or empty.</exception>
    /// <exception cref="CommentNotFoundException">Thrown when the comment doesn't exist.</exception>
    /// <exception cref="UnauthorizedException">Thrown when the editor is not the comment author.</exception>
    /// <remarks>
    ///     **Authorization Model:**
    ///     Only the comment author can edit their own comments.
    ///     Moderators/admins cannot edit user comments (design decision for authenticity).
    ///     **Edit Workflow:**
    ///     1. Fetch comment (basic query without full eager loading for performance)
    ///     2. Verify comment exists → CommentNotFoundException
    ///     3. Verify editor is author → UnauthorizedException
    ///     4. Compare new content with existing (trimmed)
    ///     5. If changed:
    ///     - Update Content property
    ///     - SaveChangesAsync
    ///     - Publish DetectInappropriateCommentMessage for re-moderation
    ///     6. Re-fetch with full navigation properties
    ///     7. Project to CommentResponse
    ///     **Content Moderation:**
    ///     After edit, comment re-analyzed for inappropriate content:
    ///     <code>
    /// DetectInappropriateCommentMessage {
    ///     CommentId: "comment123",
    ///     Content: "Updated comment text",
    ///     AuthorId: "profile456"
    /// }
    /// </code>
    ///     Background worker checks for:
    ///     - Toxicity/harassment
    ///     - Spam
    ///     - Inappropriate language
    ///     - Policy violations
    ///     **No-Op Optimization:**
    ///     If content unchanged (after trimming), skips database write and moderation.
    ///     **Example Usage:**
    ///     <code>
    /// var editRequest = new EditCommentRequest {
    ///     Content = "Updated comment with additional context."
    /// };
    ///
    /// try {
    ///     var updated = await commentService.EditCommentAsync(
    ///         "comment123",
    ///         editRequest,
    ///         currentUserProfile
    ///     );
    /// } catch (UnauthorizedException) {
    ///     // User tried to edit someone else's comment
    /// }
    /// </code>
    ///     **Security Logging:**
    ///     Unauthorized edit attempts logged with warning level:
    ///     - Who attempted (editorProfile.Id)
    ///     - What comment (commentId)
    ///     - Actual owner (comment.AuthorId)
    ///     **Response Data:**
    ///     Re-fetches comment with FullyPopulatedCommentQuery to ensure:
    ///     - Author details
    ///     - Media attachments
    ///     - Vote counts (unchanged by edit)
    ///     - All navigation properties populated
    ///     Media attachments cannot be edited (limitation: delete comment and recreate if media changes needed).
    /// </remarks>
    public async Task<CommentResponse?> EditCommentAsync(string commentId, EditCommentRequest request,
        Profile editorProfile)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentException.ThrowIfNullOrEmpty(commentId);
        ArgumentNullException.ThrowIfNull(editorProfile);

        // Validate request using FluentValidation
        var validationResult = await _editCommentValidator.ValidateAsync(request);
        if (!validationResult.IsValid)
        {
            throw new ValidationException(validationResult.Errors);
        }

        var generation = await ContentVisibilityLocks.CommitAsync(_dbContext, async () =>
        {
            var notFound = $"Comment with id={commentId} was not found for editing.";
            var visible = await ContentVisibilityLocks.LockPublicCommentAsync(_dbContext, commentId)
                ?? throw new CommentNotFoundException(notFound);
            if (visible.AuthorId != editorProfile.Id)
            {
                _logger.LogWarning("User {EditorProfileId} attempted to edit comment {CommentId} owned by {AuthorId}.",
                    editorProfile.Id, commentId, visible.AuthorId);
                throw new UnauthorizedException($"User {editorProfile.Id} is not authorized to edit comment {commentId}.");
            }

            var comment = await _dbContext.PublicComments().AsTracking().SingleAsync(c => c.Id == commentId);
            var content = request.Content?.Trim();
            if (string.IsNullOrEmpty(content) || comment.Content == content) return (long?)null;
            comment.Content = content;
            comment.UpdatedAt = DateTime.UtcNow; // the author-edit time, as for posts and job postings (#481)
            await _dbContext.SaveChangesAsync();
            return comment.ModerationGeneration;
        });
        if (generation is { } revision)
        {
            await _publishEndpoint.Publish(new DetectInappropriateCommentMessage
            {
                CommentId = commentId, ModerationGeneration = revision,
                ModerationExpiresAt = DateTimeOffset.UtcNow + AuditedModerationWork.Lifetime
            });
        }
        return await GetCommentAsync(commentId, editorProfile.Id);
    }

    /// <summary>
    ///     Processes an upvote or downvote on a comment with toggle mechanics and notification delivery.
    /// </summary>
    /// <param name="commentId">The unique identifier of the comment to vote on.</param>
    /// <param name="voterProfile">The authenticated user profile casting the vote.</param>
    /// <param name="isUpvoteIntent">True for upvote, false for downvote.</param>
    /// <returns>A task containing the updated comment response with new vote counts.</returns>
    /// <exception cref="CommentNotFoundException">Thrown when the comment doesn't exist.</exception>
    /// <exception cref="VoteException">Thrown when user tries to vote on their own comment.</exception>
    /// <remarks>
    ///     **Toggle Voting Mechanics:**
    ///     **Scenario 1: No Existing Vote**
    ///     - User upvotes → Create CommentVote(IsUpvote=true)
    ///     - User downvotes → Create CommentVote(IsUpvote=false)
    ///     **Scenario 2: Clicking Same Vote**
    ///     - User upvoted, clicks upvote again → Delete CommentVote (vote removed)
    ///     - User downvoted, clicks downvote again → Delete CommentVote (vote removed)
    ///     **Scenario 3: Switching Vote Type**
    ///     - User upvoted, clicks downvote → Update CommentVote(IsUpvote=false)
    ///     - User downvoted, clicks upvote → Update CommentVote(IsUpvote=true)
    ///     **Self-Vote Prevention:**
    ///     Users cannot vote on their own comments.
    ///     Throws VoteException with message "You cannot vote on your own comment."
    ///     **Vote Processing Logic:**
    ///     <code>
    /// existingVote = Get current user's vote on this comment
    ///
    /// if (existingVote == null) {
    ///     // No vote yet, create new
    ///     CreateCommentVote(commentId, voterId, isUpvoteIntent)
    /// } else if (existingVote.IsUpvote == isUpvoteIntent) {
    ///     // Clicking same vote type, remove vote
    ///     DeleteCommentVote(existingVote)
    /// } else {
    ///     // Switching vote type, update
    ///     existingVote.IsUpvote = isUpvoteIntent
    /// }
    /// </code>
    ///     **Notification Delivery:**
    ///     When upvote added (not on removal or downvote):
    ///     - Sends notification to comment author
    ///     - Real-time delivery via SignalR
    ///     - Persistent notification record in database
    ///     - Message: "[User] upvoted your comment"
    ///     **Example Usage:**
    ///     <code>
    /// // User clicks upvote button
    /// var updated = await commentService.VoteCommentAsync(
    ///     "comment123",
    ///     currentUserProfile,
    ///     isUpvoteIntent: true
    /// );
    /// // updated.UpvotesCount incremented
    /// // updated.CurrentUserVote == VoteType.Upvote
    ///
    /// // User clicks upvote again (toggle off)
    /// updated = await commentService.VoteCommentAsync(
    ///     "comment123",
    ///     currentUserProfile,
    ///     isUpvoteIntent: true
    /// );
    /// // updated.UpvotesCount decremented
    /// // updated.CurrentUserVote == null
    /// </code>
    ///     **Vote Count Calculation:**
    ///     - UpvotesCount: Count of CommentVotes where IsUpvote=true
    ///     - DownvotesCount: Count of CommentVotes where IsUpvote=false
    ///     - Net score: UpvotesCount - DownvotesCount
    ///     **Performance:**
    ///     - Single database query to check existing vote
    ///     - Conditional insert/update/delete (minimal writes)
    ///     - Re-fetch with full navigation for accurate counts
    ///     - Async notification delivery (non-blocking)
    ///     **UI Integration:**
    ///     Response includes CurrentUserVote field:
    ///     - null: No vote cast
    ///     - VoteType.Upvote: User upvoted
    ///     - VoteType.Downvote: User downvoted
    ///     Client uses this to render button states (highlighted/unhighlighted).
    ///     **Future Enhancements:**
    ///     - Reputation points for comment author based on votes
    ///     - Vote weight based on voter reputation
    ///     - Downvote notifications (currently only upvotes notify)
    ///     - Vote fraud detection (rapid vote changes)
    ///     This method is critical for community engagement and content quality signals.
    /// </remarks>
    public async Task<CommentResponse> VoteCommentAsync(string commentId, Profile voterProfile, bool isUpvoteIntent)
    {
        ArgumentException.ThrowIfNullOrEmpty(commentId);
        ArgumentNullException.ThrowIfNull(voterProfile);

        var notFound = $"Comment with id={commentId} was not found for voting.";
        var notify = await ContentVisibilityLocks.CommitAsync(_dbContext, async () =>
        {
            if (await ContentVisibilityLocks.LockPublicCommentAsync(_dbContext, commentId) is null)
                throw new CommentNotFoundException(notFound);

            var vote = await _dbContext.CommentVotes
                .SingleOrDefaultAsync(v => v.CommentId == commentId && v.ProfileId == voterProfile.Id);
            if (vote is null)
            {
                _dbContext.CommentVotes.Add(new CommentVote
                {
                    ProfileId = voterProfile.Id, CommentId = commentId, IsUpvote = isUpvoteIntent
                });
            }
            else if (vote.IsUpvote == isUpvoteIntent)
            {
                _dbContext.CommentVotes.Remove(vote);
                await _dbContext.SaveChangesAsync();
                return false;
            }
            else
            {
                vote.IsUpvote = isUpvoteIntent;
            }
            await _dbContext.SaveChangesAsync();
            return true;
        });
        if (notify)
        {
            var comment = await _dbContext.PublicComments().Include(c => c.Author)
                .SingleOrDefaultAsync(c => c.Id == commentId) ?? throw new CommentNotFoundException(notFound);
            await _notificationFacade.NotifyCommentVotedAsync(new CommentVote
            {
                CommentId = commentId, ProfileId = voterProfile.Id, Comment = comment, IsUpvote = isUpvoteIntent
            });
        }
        return await GetCommentAsync(commentId, voterProfile.Id) ?? throw new CommentNotFoundException(notFound);
    }

}
