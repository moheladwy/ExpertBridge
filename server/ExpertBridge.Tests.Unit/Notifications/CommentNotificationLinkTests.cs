using System.Reflection;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Core.Entities.CommentVotes;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.JobPostings;
using ExpertBridge.Core.Entities.ModerationReports;
using ExpertBridge.Core.Entities.ModerationReports;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Notifications;
using MassTransit;

namespace ExpertBridge.Tests.Unit.Notifications;

/// <summary>
///     Comment notifications link to a route the clients serve (#469): <c>/posts/{id}#comment-{id}</c> and
///     <c>/job/{id}#comment-{id}</c>, rooted and with no slash before the fragment.
/// </summary>
public sealed class CommentNotificationLinkTests
{
    private static readonly Profile Author = new()
    {
        Id = "commenter", FirstName = "Sam", Email = "sam@example.test", Username = "sam"
    };

    [Theory]
    [InlineData(false, "/posts/post-1#comment-c-1")]
    [InlineData(true, "/job/posting-1#comment-c-1")]
    public async Task NewComment_LinksToTheThread(bool onJobPosting, string expected)
    {
        var (facade, published) = Facade();

        await facade.NotifyNewCommentAsync(Comment(onJobPosting));

        published().ShouldHaveSingleItem().ActionUrl.ShouldBe(expected);
    }

    [Theory]
    [InlineData(false, "/posts/post-1#comment-c-1")]
    [InlineData(true, "/job/posting-1#comment-c-1")]
    public async Task Reply_LinksBothNoticesToTheThread(bool onJobPosting, string expected)
    {
        var (facade, published) = Facade();
        var reply = Comment(onJobPosting);
        reply.ParentComment = new Comment { Id = "parent", AuthorId = "parent-author", Content = "Q" };
        reply.ParentCommentId = "parent";

        await facade.NotifyNewReplyAsync(reply);

        var notices = published();
        notices.Count.ShouldBe(2);
        notices.ShouldAllBe(n => n.ActionUrl == expected);
    }

    [Theory]
    [InlineData(false, "/posts/post-1#comment-c-1")]
    [InlineData(true, "/job/posting-1#comment-c-1")]
    public async Task Vote_LinksToTheThread(bool onJobPosting, string expected)
    {
        var (facade, published) = Facade();
        var comment = Comment(onJobPosting);

        await facade.NotifyCommentVotedAsync(new CommentVote
        {
            CommentId = comment.Id, Comment = comment, ProfileId = "voter", IsUpvote = true
        });

        published().ShouldHaveSingleItem().ActionUrl.ShouldBe(expected);
    }

    [Theory]
    [InlineData(false, "/posts/post-1#comment-c-1")]
    [InlineData(true, "/job/posting-1#comment-c-1")]
    public async Task Restored_LinksToTheThread(bool onJobPosting, string expected)
    {
        var (facade, published) = Facade();

        await facade.NotifyCommentRestoredAsync(Comment(onJobPosting), new ModerationReport());

        published().ShouldHaveSingleItem().ActionUrl.ShouldBe(expected);
    }

    private static Comment Comment(bool onJobPosting)
    {
        var owner = new Profile { Id = "owner", Email = "owner@example.test", Username = "owner" };
        var comment = new Comment { Id = "c-1", AuthorId = Author.Id, Author = Author, Content = "Hello" };
        if (onJobPosting)
        {
            comment.JobPostingId = "posting-1";
            comment.JobPosting = new JobPosting
            {
                Id = "posting-1", Title = "T", Content = "C", Area = "Remote", AuthorId = owner.Id, Author = owner
            };
        }
        else
        {
            comment.PostId = "post-1";
            comment.Post = new Post { Id = "post-1", Title = "T", Content = "C", AuthorId = owner.Id, Author = owner };
        }

        return comment;
    }

    private static (NotificationFacade Facade, Func<List<SendNotificationMessage>> Published) Facade()
    {
        var endpoint = DispatchProxy.Create<IPublishEndpoint, Recorder>();
        var recorder = (Recorder)(object)endpoint;
        return (new NotificationFacade(endpoint),
            () => [.. recorder.Messages.OfType<SendNotificationsRequestMessage>().SelectMany(m => m.Notifications)]);
    }

    public class Recorder : DispatchProxy
    {
        public List<object?> Messages { get; } = [];

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.Name != "Publish") throw new NotSupportedException(targetMethod?.Name);
            Messages.Add(args?.FirstOrDefault());
            return Task.CompletedTask;
        }
    }
}
