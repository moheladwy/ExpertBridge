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

    [Fact]
    public async Task SelectFlatCommentResponse_WithBuildCommentTree_ShouldNestRepliesAtAllDepths()
    {
        // Arrange
        var author = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var now = DateTime.UtcNow;

        var root = TestDataBuilder.CreateComment(author.Id, "Root", "post-123", id: "root", createdAt: now);
        var laterReply = TestDataBuilder.CreateComment(
            author.Id, "Later reply", "post-123", parentCommentId: "root", id: "reply-b", createdAt: now.AddMinutes(2));
        var earlierReply = TestDataBuilder.CreateComment(
            author.Id, "Earlier reply", "post-123", parentCommentId: "root", id: "reply-a", createdAt: now.AddMinutes(1));
        var nestedReply = TestDataBuilder.CreateComment(
            author.Id, "Nested reply", "post-123", parentCommentId: "reply-a", id: "reply-a-1",
            createdAt: now.AddMinutes(3));
        var deepReply = TestDataBuilder.CreateComment(
            author.Id, "Deep reply", "post-123", parentCommentId: "reply-a-1", id: "reply-a-1-1",
            createdAt: now.AddMinutes(4));

        _context.Profiles.Add(author);
        _context.Comments.AddRange(root, laterReply, earlierReply, nestedReply, deepReply);
        await _context.SaveChangesAsync();

        // SaveChanges stamps CreatedAt on insert, so set the intended timestamps afterwards.
        root.CreatedAt = now;
        earlierReply.CreatedAt = now.AddMinutes(1);
        laterReply.CreatedAt = now.AddMinutes(2);
        nestedReply.CreatedAt = now.AddMinutes(3);
        deepReply.CreatedAt = now.AddMinutes(4);
        await _context.SaveChangesAsync();

        // Act
        var flat = await _context.Comments
            .Where(c => c.PostId == "post-123")
            .SelectFlatCommentResponse(null)
            .ToListAsync();
        var tree = flat.BuildCommentTree();

        // Assert
        tree.Count.ShouldBe(1);
        tree[0].Id.ShouldBe("root");
        tree[0].Replies.Select(r => r.Id).ShouldBe(["reply-a", "reply-b"]);
        tree[0].Replies[0].Replies.Single().Id.ShouldBe("reply-a-1");
        tree[0].Replies[0].Replies[0].Replies.Single().Id.ShouldBe("reply-a-1-1");
        tree[0].Replies[0].Replies[0].Replies[0].ParentCommentId.ShouldBe("reply-a-1");
    }

    [Fact]
    public async Task SelectFlatCommentResponse_ShouldComputeVotesAndUserVoteStateForReplies()
    {
        // Arrange
        var author = TestDataBuilder.CreateProfile(id: "author-profile-1", userId: "author-user-1");
        var root = TestDataBuilder.CreateComment(author.Id, postId: "post-123", id: "root");
        var reply = TestDataBuilder.CreateComment(author.Id, postId: "post-123", parentCommentId: "root", id: "reply");

        _context.Profiles.Add(author);
        _context.Comments.AddRange(root, reply);
        _context.Set<CommentVote>().AddRange(
            TestDataBuilder.CreateCommentVote("root", "voter-1"),
            TestDataBuilder.CreateCommentVote("reply", "current-user-profile"),
            TestDataBuilder.CreateCommentVote("reply", "voter-1"),
            TestDataBuilder.CreateCommentVote("reply", "voter-2", false));
        await _context.SaveChangesAsync();

        // Act
        var tree = (await _context.Comments
                .Where(c => c.PostId == "post-123")
                .SelectFlatCommentResponse("current-user-profile")
                .ToListAsync())
            .BuildCommentTree();

        // Assert
        var rootResponse = tree.Single();
        rootResponse.Upvotes.ShouldBe(1);
        rootResponse.Downvotes.ShouldBe(0);
        rootResponse.IsUpvoted.ShouldBeFalse();

        var replyResponse = rootResponse.Replies.Single();
        replyResponse.Upvotes.ShouldBe(2);
        replyResponse.Downvotes.ShouldBe(1);
        replyResponse.IsUpvoted.ShouldBeTrue();
        replyResponse.IsDownvoted.ShouldBeFalse();
    }

    [Fact]
    public async Task SelectFlatCommentResponse_ShouldProjectAuthorAndMedias()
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
        var media = (CommentMedia)TestDataBuilder.CreatePostMedia(
            commentId: "comment-1", key: "photo.jpg", type: "image/jpeg", id: "media-1");

        _context.Profiles.Add(author);
        _context.Comments.Add(comment);
        _context.Add(media);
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
        var mediaResponse = result.Medias!.Single();
        mediaResponse.Id.ShouldBe("media-1");
        mediaResponse.Type.ShouldBe("image/jpeg");
        mediaResponse.Url.ShouldBe("https://expert-bridge-media.s3.amazonaws.com/photo.jpg");
    }

    [Fact]
    public async Task SelectFlatCommentResponse_ShouldExcludeDeletedCommentsRepliesAndAuthors()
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

        _context.Profiles.AddRange(author, deletedAuthor);
        _context.Comments.AddRange(visibleRoot, deletedRoot, orphanReply, deletedAuthorReply);
        await _context.SaveChangesAsync();

        // Act
        var tree = (await _context.Comments
                .Where(c => c.PostId == "post-123")
                .SelectFlatCommentResponse(null)
                .ToListAsync())
            .BuildCommentTree();

        // Assert
        tree.Select(c => c.Id).ShouldBe(["visible-root"]);
        tree[0].Replies.ShouldBeEmpty();
    }

    [Fact]
    public void BuildCommentTree_ShouldHandleVeryDeepThreadsWithoutRecursion()
    {
        // Arrange
        const int depth = 100_000;
        var start = DateTime.UtcNow;
        var flat = Enumerable.Range(0, depth)
            .Select(i => new CommentResponse
            {
                Id = $"c{i}",
                AuthorId = "author",
                Content = "x",
                ParentCommentId = i == 0 ? null : $"c{i - 1}",
                CreatedAt = start.AddSeconds(i)
            })
            .ToList();

        // Act
        var tree = flat.BuildCommentTree();

        // Assert
        tree.Count.ShouldBe(1);
        var node = tree[0];
        var levels = 1;
        while (node.Replies.Count > 0)
        {
            node = node.Replies.Single();
            levels++;
        }

        levels.ShouldBe(depth);
    }

    [Fact]
    public void BuildCommentTree_ShouldOmitCommentsInParentCycles()
    {
        // Arrange
        var now = DateTime.UtcNow;
        List<CommentResponse> flat =
        [
            new() { Id = "root", AuthorId = "a", Content = "x", CreatedAt = now },
            new() { Id = "a", AuthorId = "a", Content = "x", ParentCommentId = "b", CreatedAt = now },
            new() { Id = "b", AuthorId = "a", Content = "x", ParentCommentId = "a", CreatedAt = now }
        ];

        // Act
        var tree = flat.BuildCommentTree();

        // Assert
        tree.Select(c => c.Id).ShouldBe(["root"]);
        tree[0].Replies.ShouldBeEmpty();
    }
}
