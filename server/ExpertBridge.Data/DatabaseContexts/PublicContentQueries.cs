using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.JobPostings;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Data.DatabaseContexts;

/// <summary>Effective visibility for public queries, independent of moderator/owner access to stored rows.</summary>
public static class PublicContentQueries
{
    public static IQueryable<Profile> PublicProfiles(this ExpertBridgeDbContext db) =>
        db.Profiles.AsNoTracking().Where(p => !p.IsBanned && !p.User.IsBanned);

    public static IQueryable<Post> PublicPosts(this ExpertBridgeDbContext db)
    {
        var authors = db.PublicProfiles();
        return db.Posts.AsNoTracking().Where(p => authors.Any(a => a.Id == p.AuthorId));
    }

    public static IQueryable<JobPosting> PublicJobPostings(this ExpertBridgeDbContext db)
    {
        var authors = db.PublicProfiles();
        return db.JobPostings.AsNoTracking().Where(j => authors.Any(a => a.Id == j.AuthorId));
    }

    public static IQueryable<Comment> PublicComments(this ExpertBridgeDbContext db)
    {
        var authors = db.PublicProfiles();
        var posts = db.PublicPosts();
        var jobs = db.PublicJobPostings();
        return db.Comments.AsNoTracking().Where(c => authors.Any(a => a.Id == c.AuthorId) &&
            ((c.PostId != null && c.JobPostingId == null && posts.Any(p => p.Id == c.PostId)) ||
             (c.JobPostingId != null && c.PostId == null && jobs.Any(j => j.Id == c.JobPostingId))) &&
            (c.ParentCommentId == null || HasPublicCommentAncestry(c.ParentCommentId, c.PostId, c.JobPostingId)));
    }

    internal static bool HasPublicCommentAncestry(string parentId, string? postId, string? jobPostingId) =>
        throw new NotSupportedException("Only valid inside a PostgreSQL query.");
}