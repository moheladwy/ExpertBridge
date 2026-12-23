// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

namespace ExpertBridge.Tests.Unit.Contract.Queries;

/// <summary>
///     Tests for <see cref="CommentQueries" /> extension methods.
/// </summary>
public sealed class CommentQueriesTests : IDisposable
{
    private readonly ExpertBridgeDbContext _context;

    public CommentQueriesTests()
    {
        _context = InMemoryDbContextFixture.Create();
    }

    public void Dispose()
    {
        _context.Dispose();
    }

    [Fact]
    public async Task SelectCommentResponseFromFullComment_ShouldProjectBasicProperties()
    {
        // Arrange
        var authorProfile = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var comment = TestDataBuilder.CreateComment(
            authorProfile.Id,
            "This is a test comment",
            "post-123",
            id: "comment-1"
        );

        _context.Profiles.Add(authorProfile);
        _context.Comments.Add(comment);
        await _context.SaveChangesAsync();

        // Act
        var result = await _context.Comments
            .FullyPopulatedCommentQuery()
            .SelectCommentResponseFromFullComment(null)
            .FirstAsync();

        // Assert
        result.ShouldNotBeNull();
        result.Id.ShouldBe("comment-1");
        result.Content.ShouldBe("This is a test comment");
        result.PostId.ShouldBe("post-123");
        result.AuthorId.ShouldBe(authorProfile.Id);
        result.ParentCommentId.ShouldBeNull();
        result.JobPostingId.ShouldBeNull();
    }

    [Fact]
    public async Task SelectCommentResponseFromFullComment_ShouldProjectAuthorDetails()
    {
        // Arrange
        var authorProfile = TestDataBuilder.CreateProfile(
            id: "author-profile-1",
            userId: "author-user-1",
            firstName: "John",
            lastName: "Doe",
            username: "johndoe",
            jobTitle: "Software Engineer",
            profilePictureUrl: "https://example.com/john.jpg"
        );
        var comment = TestDataBuilder.CreateComment(authorProfile.Id, postId: "post-123");

        _context.Profiles.Add(authorProfile);
        _context.Comments.Add(comment);
        await _context.SaveChangesAsync();

        // Act
        var result = await _context.Comments
            .FullyPopulatedCommentQuery()
            .SelectCommentResponseFromFullComment(null)
            .FirstAsync();

        // Assert
        result.Author.ShouldNotBeNull();
        result.Author.Id.ShouldBe(authorProfile.Id);
        result.Author.UserId.ShouldBe("author-user-1");
        result.Author.FirstName.ShouldBe("John");
        result.Author.LastName.ShouldBe("Doe");
        result.Author.Username.ShouldBe("johndoe");
        result.Author.JobTitle.ShouldBe("Software Engineer");
        result.Author.ProfilePictureUrl.ShouldBe("https://example.com/john.jpg");
    }

    [Fact]
    public async Task SelectCommentResponseFromFullComment_ShouldCalculateVoteCounts()
    {
        // Arrange
        var authorProfile = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var comment = TestDataBuilder.CreateComment(authorProfile.Id, postId: "post-123", id: "comment-1");

        // Create 3 upvotes and 2 downvotes
        var upvote1 = TestDataBuilder.CreateCommentVote("comment-1", "voter-1");
        var upvote2 = TestDataBuilder.CreateCommentVote("comment-1", "voter-2");
        var upvote3 = TestDataBuilder.CreateCommentVote("comment-1", "voter-3");
        var downvote1 = TestDataBuilder.CreateCommentVote("comment-1", "voter-4", false);
        var downvote2 = TestDataBuilder.CreateCommentVote("comment-1", "voter-5", false);

        comment.Votes = [upvote1, upvote2, upvote3, downvote1, downvote2];

        _context.Profiles.Add(authorProfile);
        _context.Comments.Add(comment);
        await _context.SaveChangesAsync();

        // Act
        var result = await _context.Comments
            .FullyPopulatedCommentQuery()
            .SelectCommentResponseFromFullComment(null)
            .FirstAsync();

        // Assert
        result.Upvotes.ShouldBe(3);
        result.Downvotes.ShouldBe(2);
    }

    [Fact]
    public async Task SelectCommentResponseFromFullComment_ShouldIndicateUserUpvoteState()
    {
        // Arrange
        var authorProfile = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var currentUserProfile = TestDataBuilder.CreateProfile(id: "current-user-profile", userId: "current-user");
        var comment = TestDataBuilder.CreateComment(authorProfile.Id, postId: "post-123", id: "comment-1");
        var userUpvote = TestDataBuilder.CreateCommentVote("comment-1", "current-user-profile");

        comment.Votes = [userUpvote];

        _context.Profiles.AddRange(authorProfile, currentUserProfile);
        _context.Comments.Add(comment);
        await _context.SaveChangesAsync();

        // Act
        var result = await _context.Comments
            .FullyPopulatedCommentQuery()
            .SelectCommentResponseFromFullComment("current-user-profile")
            .FirstAsync();

        // Assert
        result.IsUpvoted.ShouldBeTrue();
        result.IsDownvoted.ShouldBeFalse();
    }

    [Fact]
    public async Task SelectCommentResponseFromFullComment_ShouldIndicateUserDownvoteState()
    {
        // Arrange
        var authorProfile = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var currentUserProfile = TestDataBuilder.CreateProfile(id: "current-user-profile", userId: "current-user");
        var comment = TestDataBuilder.CreateComment(authorProfile.Id, postId: "post-123", id: "comment-1");
        var userDownvote = TestDataBuilder.CreateCommentVote("comment-1", "current-user-profile", false);

        comment.Votes = [userDownvote];

        _context.Profiles.AddRange(authorProfile, currentUserProfile);
        _context.Comments.Add(comment);
        await _context.SaveChangesAsync();

        // Act
        var result = await _context.Comments
            .FullyPopulatedCommentQuery()
            .SelectCommentResponseFromFullComment("current-user-profile")
            .FirstAsync();

        // Assert
        result.IsUpvoted.ShouldBeFalse();
        result.IsDownvoted.ShouldBeTrue();
    }

    [Fact]
    public async Task SelectCommentResponseFromFullComment_ShouldProjectNestedReplies()
    {
        // Arrange
        var authorProfile = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var replyAuthorProfile = TestDataBuilder.CreateProfile(id: "reply-author-profile", userId: "reply-author-user");

        var parentComment = TestDataBuilder.CreateComment(
            authorProfile.Id,
            postId: "post-123",
            id: "parent-comment",
            content: "Parent comment"
        );

        var reply1 = TestDataBuilder.CreateComment(
            replyAuthorProfile.Id,
            postId: "post-123",
            id: "reply-1",
            content: "Reply 1",
            parentCommentId: "parent-comment"
        );

        var reply2 = TestDataBuilder.CreateComment(
            replyAuthorProfile.Id,
            postId: "post-123",
            id: "reply-2",
            content: "Reply 2",
            parentCommentId: "parent-comment"
        );

        parentComment.Replies = [reply1, reply2];

        _context.Profiles.AddRange(authorProfile, replyAuthorProfile);
        _context.Comments.AddRange(parentComment, reply1, reply2);
        await _context.SaveChangesAsync();

        // Act
        var result = await _context.Comments
            .FullyPopulatedCommentQuery()
            .SelectCommentResponseFromFullComment(null)
            .FirstAsync();

        // Assert
        result.Replies.ShouldNotBeNull();
        result.Replies.Count.ShouldBe(2);
        result.Replies.First().Content.ShouldBe("Reply 1");
        result.Replies.Last().Content.ShouldBe("Reply 2");
        result.Replies.First().ParentCommentId.ShouldBe("parent-comment");
        result.Replies.First().Author.ShouldNotBeNull();
        result.Replies.First().Author!.Id.ShouldBe(replyAuthorProfile.Id);
    }

    [Fact]
    public async Task SelectCommentResponseFromFullComment_ShouldProjectDates()
    {
        // Arrange
        var authorProfile = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var comment = TestDataBuilder.CreateComment(
            authorProfile.Id,
            postId: "post-123"
        );

        _context.Profiles.Add(authorProfile);
        _context.Comments.Add(comment);
        await _context.SaveChangesAsync();

        // Set UpdatedAt after save to test projection
        comment.UpdatedAt = new DateTime(2024, 1, 16, 14, 45, 0, DateTimeKind.Utc);
        await _context.SaveChangesAsync();

        // Act
        var result = await _context.Comments
            .FullyPopulatedCommentQuery()
            .SelectCommentResponseFromFullComment(null)
            .FirstAsync();

        // Assert
        result.CreatedAt.ShouldNotBe(default);
        result.LastModified.ShouldBe(new DateTime(2024, 1, 16, 14, 45, 0, DateTimeKind.Utc));
        result.EditedAt.ShouldBe(new DateTime(2024, 1, 16, 14, 45, 0, DateTimeKind.Utc));
    }

    [Fact]
    public async Task FullyPopulatedCommentQuery_ShouldFilterTopLevelCommentsOnly()
    {
        // Arrange
        var authorProfile = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");

        var parentComment1 = TestDataBuilder.CreateComment(
            authorProfile.Id,
            postId: "post-123",
            id: "parent-1",
            content: "Parent 1"
        );

        var parentComment2 = TestDataBuilder.CreateComment(
            authorProfile.Id,
            postId: "post-123",
            id: "parent-2",
            content: "Parent 2"
        );

        var reply = TestDataBuilder.CreateComment(
            authorProfile.Id,
            postId: "post-123",
            id: "reply-1",
            content: "Reply to parent 1",
            parentCommentId: "parent-1"
        );

        _context.Profiles.Add(authorProfile);
        _context.Comments.AddRange(parentComment1, parentComment2, reply);
        await _context.SaveChangesAsync();

        // Act
        var results = await _context.Comments
            .FullyPopulatedCommentQuery()
            .SelectCommentResponseFromFullComment(null)
            .ToListAsync();

        // Assert
        results.Count.ShouldBe(2); // Only parent comments, reply is nested
        results.ShouldAllBe(c => c.ParentCommentId == null);
    }

    [Fact]
    public async Task SelectCommentResponseFromFullComment_ShouldHandleJobPostingComments()
    {
        // Arrange
        var authorProfile = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var comment = TestDataBuilder.CreateComment(
            authorProfile.Id,
            jobPostingId: "job-posting-456",
            content: "Comment on job posting"
        );

        _context.Profiles.Add(authorProfile);
        _context.Comments.Add(comment);
        await _context.SaveChangesAsync();

        // Act
        var result = await _context.Comments
            .FullyPopulatedCommentQuery()
            .SelectCommentResponseFromFullComment(null)
            .FirstAsync();

        // Assert
        result.JobPostingId.ShouldBe("job-posting-456");
        result.PostId.ShouldBeNull();
    }

    [Fact]
    public async Task SelectCommentResponseFromFullComment_ShouldReturnEmptyForNoComments()
    {
        // Act
        var results = await _context.Comments
            .FullyPopulatedCommentQuery()
            .SelectCommentResponseFromFullComment(null)
            .ToListAsync();

        // Assert
        results.ShouldBeEmpty();
    }

    [Fact]
    public async Task FullyPopulatedCommentQuery_WithPredicate_ShouldFilterCorrectly()
    {
        // Arrange
        var authorProfile = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");

        var comment1 = TestDataBuilder.CreateComment(
            authorProfile.Id,
            postId: "post-123",
            id: "comment-1",
            content: "Comment for post 123"
        );

        var comment2 = TestDataBuilder.CreateComment(
            authorProfile.Id,
            postId: "post-456",
            id: "comment-2",
            content: "Comment for post 456"
        );

        _context.Profiles.Add(authorProfile);
        _context.Comments.AddRange(comment1, comment2);
        await _context.SaveChangesAsync();

        // Act
        var results = await _context.Comments
            .FullyPopulatedCommentQuery(c => c.PostId == "post-123")
            .SelectCommentResponseFromFullComment(null)
            .ToListAsync();

        // Assert
        results.Count.ShouldBe(1);
        results.First().PostId.ShouldBe("post-123");
        results.First().Content.ShouldBe("Comment for post 123");
    }

    /// <summary>
    ///     Replies at every depth are returned under their top-level comment, ordered by CreatedAt, keeping their
    ///     real ParentCommentId, so the response is always two levels deep.
    /// </summary>
    [Fact]
    public async Task SelectFlatCommentResponse_WithBuildCommentTree_ShouldGroupAllDescendantsUnderTopLevelComment()
    {
        // Arrange
        var author = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var root = TestDataBuilder.CreateComment(author.Id, "Root", "post-123", id: "root");
        var laterReply = TestDataBuilder.CreateComment(
            author.Id, "Later reply", "post-123", parentCommentId: "root", id: "reply-b");
        var earlierReply = TestDataBuilder.CreateComment(
            author.Id, "Earlier reply", "post-123", parentCommentId: "root", id: "reply-a");
        var nestedReply = TestDataBuilder.CreateComment(
            author.Id, "Nested reply", "post-123", parentCommentId: "reply-a", id: "reply-a-1");
        var deepReply = TestDataBuilder.CreateComment(
            author.Id, "Deep reply", "post-123", parentCommentId: "reply-a-1", id: "reply-a-1-1");

        _context.Profiles.Add(author);
        _context.Comments.AddRange(root, laterReply, earlierReply, nestedReply, deepReply);
        await _context.SaveChangesAsync();
        await SetCreatedAtAsync(
            (root, 0), (earlierReply, 1), (nestedReply, 2), (laterReply, 3), (deepReply, 4));

        // Act
        var tree = (await _context.Comments
                .Where(c => c.PostId == "post-123")
                .SelectFlatCommentResponse(null)
                .ToListAsync())
            .BuildCommentTree();

        // Assert
        tree.Select(c => c.Id).ShouldBe(["root"]);
        tree[0].Replies.Select(r => r.Id).ShouldBe(["reply-a", "reply-a-1", "reply-b", "reply-a-1-1"]);
        tree[0].Replies.Select(r => r.ParentCommentId).ShouldBe(["root", "reply-a", "root", "reply-a-1"]);
        tree[0].Replies.ShouldAllBe(r => r.Replies.Count == 0);
    }

    /// <summary>
    ///     Roots and replies are ordered by CreatedAt even when that disagrees with ID order, and ties on CreatedAt
    ///     are broken by ordinal ID.
    /// </summary>
    [Fact]
    public void BuildCommentTree_ShouldOrderByCreatedAtThenId()
    {
        // Arrange
        var t0 = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        List<CommentResponse> flat =
        [
            Response("a-root", null, t0.AddMinutes(5)),
            Response("z-root", null, t0),
            Response("y-reply", "z-root", t0.AddMinutes(1)),
            Response("x-reply", "z-root", t0.AddMinutes(2)),
            Response("c-tie", "a-root", t0.AddMinutes(6)),
            Response("b-tie", "a-root", t0.AddMinutes(6))
        ];

        // Act
        var tree = flat.BuildCommentTree();

        // Assert
        tree.Select(c => c.Id).ShouldBe(["z-root", "a-root"]);
        tree[0].Replies.Select(r => r.Id).ShouldBe(["y-reply", "x-reply"]);
        tree[1].Replies.Select(r => r.Id).ShouldBe(["b-tie", "c-tie"]);
    }

    /// <summary>
    ///     Vote counts and the caller's up/down vote state are computed for top-level comments and replies.
    /// </summary>
    [Fact]
    public async Task SelectFlatCommentResponse_ShouldComputeVotesAndCallerVoteState()
    {
        // Arrange
        var author = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var caller = TestDataBuilder.CreateProfile(id: "caller-profile", userId: "caller-user");
        var voter1 = TestDataBuilder.CreateProfile(id: "voter-1", userId: "voter-user-1");
        var voter2 = TestDataBuilder.CreateProfile(id: "voter-2", userId: "voter-user-2");
        var root = TestDataBuilder.CreateComment(author.Id, postId: "post-123", id: "root");
        var reply = TestDataBuilder.CreateComment(author.Id, postId: "post-123", parentCommentId: "root", id: "reply");

        _context.Profiles.AddRange(author, caller, voter1, voter2);
        _context.Comments.AddRange(root, reply);
        _context.Set<CommentVote>().AddRange(
            TestDataBuilder.CreateCommentVote("root", voter1.Id),
            TestDataBuilder.CreateCommentVote("root", caller.Id, false),
            TestDataBuilder.CreateCommentVote("reply", caller.Id),
            TestDataBuilder.CreateCommentVote("reply", voter1.Id),
            TestDataBuilder.CreateCommentVote("reply", voter2.Id, false));
        await _context.SaveChangesAsync();

        // Act
        var tree = (await _context.Comments
                .Where(c => c.PostId == "post-123")
                .SelectFlatCommentResponse(caller.Id)
                .ToListAsync())
            .BuildCommentTree();

        // Assert
        var rootResponse = tree.Single();
        rootResponse.Upvotes.ShouldBe(1);
        rootResponse.Downvotes.ShouldBe(1);
        rootResponse.IsUpvoted.ShouldBeFalse();
        rootResponse.IsDownvoted.ShouldBeTrue();

        var replyResponse = rootResponse.Replies.Single();
        replyResponse.Upvotes.ShouldBe(2);
        replyResponse.Downvotes.ShouldBe(1);
        replyResponse.IsUpvoted.ShouldBeTrue();
        replyResponse.IsDownvoted.ShouldBeFalse();
    }

    /// <summary>
    ///     Anonymous callers (the API passes <see cref="string.Empty" />; other callers may pass null) see vote
    ///     counts but never an up/down vote state, even when votes exist.
    /// </summary>
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public async Task SelectFlatCommentResponse_ShouldNotMarkVotesForAnonymousCaller(string? callerProfileId)
    {
        // Arrange
        var author = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var voter = TestDataBuilder.CreateProfile(id: "voter-1", userId: "voter-user-1");
        var root = TestDataBuilder.CreateComment(author.Id, postId: "post-123", id: "root");

        _context.Profiles.AddRange(author, voter);
        _context.Comments.Add(root);
        _context.Set<CommentVote>().AddRange(
            TestDataBuilder.CreateCommentVote("root", voter.Id),
            TestDataBuilder.CreateCommentVote("root", author.Id, false));
        await _context.SaveChangesAsync();

        // Act
        var result = await _context.Comments
            .Where(c => c.PostId == "post-123")
            .SelectFlatCommentResponse(callerProfileId)
            .SingleAsync();

        // Assert
        result.Upvotes.ShouldBe(1);
        result.Downvotes.ShouldBe(1);
        result.IsUpvoted.ShouldBeFalse();
        result.IsDownvoted.ShouldBeFalse();
    }

    /// <summary>
    ///     The author is projected to <see cref="AuthorResponse" />; soft-deleted medias are excluded and the rest
    ///     are ordered by CreatedAt.
    /// </summary>
    [Fact]
    public async Task SelectFlatCommentResponse_ShouldProjectAuthorAndVisibleMediasInOrder()
    {
        // Arrange
        var author = TestDataBuilder.CreateProfile(
            id: "author-profile-1",
            userId: "author-user-1",
            firstName: "Jane",
            lastName: "Doe",
            username: "janedoe",
            jobTitle: "Plumber");
        var comment = TestDataBuilder.CreateComment(author.Id, postId: "post-123", id: "comment-1");
        var secondMedia = (CommentMedia)TestDataBuilder.CreatePostMedia(
            commentId: "comment-1", key: "second.jpg", type: "image/jpeg", id: "media-a");
        var firstMedia = (CommentMedia)TestDataBuilder.CreatePostMedia(
            commentId: "comment-1", key: "first.png", type: "image/png", id: "media-b");
        var deletedMedia = (CommentMedia)TestDataBuilder.CreatePostMedia(
            commentId: "comment-1", key: "deleted.jpg", id: "media-c");
        deletedMedia.IsDeleted = true;

        _context.Profiles.Add(author);
        _context.Comments.Add(comment);
        _context.AddRange(secondMedia, firstMedia, deletedMedia);
        await _context.SaveChangesAsync();
        firstMedia.CreatedAt = DateTime.UtcNow.AddMinutes(-2);
        secondMedia.CreatedAt = DateTime.UtcNow.AddMinutes(-1);
        await _context.SaveChangesAsync();

        // Act
        var result = await _context.Comments
            .Where(c => c.PostId == "post-123")
            .SelectFlatCommentResponse(null)
            .SingleAsync();

        // Assert
        result.Author.ShouldNotBeNull();
        result.Author!.Id.ShouldBe("author-profile-1");
        result.Author.UserId.ShouldBe("author-user-1");
        result.Author.FirstName.ShouldBe("Jane");
        result.Author.LastName.ShouldBe("Doe");
        result.Author.Username.ShouldBe("janedoe");
        result.Author.JobTitle.ShouldBe("Plumber");
        result.Medias.ShouldNotBeNull();
        result.Medias!.Select(m => m.Id).ShouldBe(["media-b", "media-a"]);
        result.Medias[0].Type.ShouldBe("image/png");
        result.Medias[0].Url.ShouldBe("https://expert-bridge-media.s3.amazonaws.com/first.png");
    }

    /// <summary>
    ///     Soft-deleted comments, comments by soft-deleted authors, and every reply below a soft-deleted ancestor
    ///     are excluded.
    /// </summary>
    [Fact]
    public async Task SelectFlatCommentResponse_ShouldExcludeDeletedCommentsTheirDescendantsAndDeletedAuthors()
    {
        // Arrange
        var author = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var deletedAuthor = TestDataBuilder.CreateProfile(id: "deleted-profile", userId: "deleted-user");
        deletedAuthor.IsDeleted = true;

        var visibleRoot = TestDataBuilder.CreateComment(author.Id, postId: "post-123", id: "visible-root");
        var deletedRoot = TestDataBuilder.CreateComment(author.Id, postId: "post-123", id: "deleted-root");
        deletedRoot.IsDeleted = true;
        var orphanReply = TestDataBuilder.CreateComment(
            author.Id, postId: "post-123", parentCommentId: "deleted-root", id: "orphan-reply");
        var deletedAuthorReply = TestDataBuilder.CreateComment(
            deletedAuthor.Id, postId: "post-123", parentCommentId: "visible-root", id: "deleted-author-reply");
        var deletedMiddle = TestDataBuilder.CreateComment(
            author.Id, postId: "post-123", parentCommentId: "visible-root", id: "deleted-middle");
        deletedMiddle.IsDeleted = true;
        var belowDeletedMiddle = TestDataBuilder.CreateComment(
            author.Id, postId: "post-123", parentCommentId: "deleted-middle", id: "below-deleted-middle");
        var visibleReply = TestDataBuilder.CreateComment(
            author.Id, postId: "post-123", parentCommentId: "visible-root", id: "visible-reply");

        _context.Profiles.AddRange(author, deletedAuthor);
        _context.Comments.AddRange(
            visibleRoot, deletedRoot, orphanReply, deletedAuthorReply, deletedMiddle, belowDeletedMiddle,
            visibleReply);
        await _context.SaveChangesAsync();

        // Act
        var tree = (await _context.Comments
                .Where(c => c.PostId == "post-123")
                .SelectFlatCommentResponse(null)
                .ToListAsync())
            .BuildCommentTree();

        // Assert
        tree.Select(c => c.Id).ShouldBe(["visible-root"]);
        tree[0].Replies.Select(r => r.Id).ShouldBe(["visible-reply"]);
    }

    /// <summary>
    ///     A very deep reply chain is grouped without recursion and still yields a two-level response.
    /// </summary>
    [Fact]
    public void BuildCommentTree_ShouldFlattenVeryDeepThreadsWithoutRecursion()
    {
        // Arrange
        const int depth = 100_000;
        var start = DateTime.UtcNow;
        var flat = Enumerable.Range(0, depth)
            .Select(i => Response($"c{i}", i == 0 ? null : $"c{i - 1}", start.AddSeconds(i)))
            .Reverse()
            .ToList();

        // Act
        var tree = flat.BuildCommentTree();

        // Assert
        tree.Count.ShouldBe(1);
        tree[0].Replies.Count.ShouldBe(depth - 1);
        tree[0].Replies[^1].Id.ShouldBe($"c{depth - 1}");
        tree[0].Replies[^1].ParentCommentId.ShouldBe($"c{depth - 2}");
        tree[0].Replies.ShouldAllBe(r => r.Replies.Count == 0);
    }

    /// <summary>
    ///     Comments in a parent cycle, and anything below one, never reach a top-level comment and are omitted.
    /// </summary>
    [Fact]
    public void BuildCommentTree_ShouldOmitCommentsInOrBelowParentCycles()
    {
        // Arrange
        var now = DateTime.UtcNow;
        List<CommentResponse> flat =
        [
            Response("root", null, now),
            Response("a", "b", now),
            Response("b", "a", now),
            Response("below-cycle", "a", now),
            Response("self", "self", now)
        ];

        // Act
        var tree = flat.BuildCommentTree();

        // Assert
        tree.Select(c => c.Id).ShouldBe(["root"]);
        tree[0].Replies.ShouldBeEmpty();
    }

    /// <summary>
    ///     When several inputs share an ID only the first is used, so no duplicate nodes are returned.
    /// </summary>
    [Fact]
    public void BuildCommentTree_ShouldUseFirstOccurrenceOfDuplicateIds()
    {
        // Arrange
        var now = DateTime.UtcNow;
        var firstRoot = Response("root", null, now) with { Content = "first" };
        var reply = Response("reply", "root", now.AddMinutes(1));
        List<CommentResponse> flat = [firstRoot, reply, Response("root", null, now) with { Content = "second" }, reply];

        // Act
        var tree = flat.BuildCommentTree();

        // Assert
        tree.Count.ShouldBe(1);
        tree[0].Content.ShouldBe("first");
        tree[0].Replies.Select(r => r.Id).ShouldBe(["reply"]);
    }

    /// <summary>
    ///     The input responses are not modified; new instances are returned.
    /// </summary>
    [Fact]
    public void BuildCommentTree_ShouldNotModifyInput()
    {
        // Arrange
        var now = DateTime.UtcNow;
        var root = Response("root", null, now);
        var reply = Response("reply", "root", now.AddMinutes(1));
        var nested = Response("nested", "reply", now.AddMinutes(2));
        var staleReply = Response("stale", "root", now);
        root.Replies.Add(staleReply);

        // Act
        var tree = new List<CommentResponse> { root, reply, nested }.BuildCommentTree();

        // Assert
        tree[0].ShouldNotBeSameAs(root);
        tree[0].Replies.Select(r => r.Id).ShouldBe(["reply", "nested"]);
        root.Replies.ShouldBe([staleReply]);
        reply.Replies.ShouldBeEmpty();
    }

    /// <summary>
    ///     A reply can be loaded by its own ID (used by the single-comment, edit and vote endpoints).
    /// </summary>
    [Fact]
    public async Task FullyPopulatedCommentByIdQuery_ShouldLoadReplies()
    {
        // Arrange
        var author = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var root = TestDataBuilder.CreateComment(author.Id, postId: "post-123", id: "root");
        var reply = TestDataBuilder.CreateComment(
            author.Id, "The reply", "post-123", parentCommentId: "root", id: "reply");
        _context.Profiles.Add(author);
        _context.Comments.AddRange(root, reply);
        _context.Set<CommentVote>().Add(TestDataBuilder.CreateCommentVote("reply", author.Id));
        await _context.SaveChangesAsync();

        // Act
        var byTopLevelFilter = await _context.Comments
            .FullyPopulatedCommentQuery(c => c.Id == "reply")
            .SelectCommentResponseFromFullComment(author.Id)
            .FirstOrDefaultAsync();
        var byId = await _context.Comments
            .FullyPopulatedCommentByIdQuery("reply")
            .SelectCommentResponseFromFullComment(author.Id)
            .FirstOrDefaultAsync();

        // Assert
        byTopLevelFilter.ShouldBeNull();
        byId.ShouldNotBeNull();
        byId!.Content.ShouldBe("The reply");
        byId.ParentCommentId.ShouldBe("root");
        byId.Upvotes.ShouldBe(1);
        byId.IsUpvoted.ShouldBeTrue();
    }

    private static CommentResponse Response(string id, string? parentId, DateTime createdAt)
    {
        return new CommentResponse
        {
            Id = id,
            AuthorId = "author",
            Content = "x",
            ParentCommentId = parentId,
            CreatedAt = createdAt
        };
    }

    /// <summary>
    ///     SaveChanges stamps CreatedAt on insert, so ordering tests set their timestamps afterwards.
    /// </summary>
    private async Task SetCreatedAtAsync(params (Comment Comment, int Minutes)[] stamps)
    {
        var t0 = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        foreach (var (comment, minutes) in stamps)
        {
            comment.CreatedAt = t0.AddMinutes(minutes);
        }

        await _context.SaveChangesAsync();
    }
}
