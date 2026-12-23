using ExpertBridge.Contract.Queries;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Tests.Integration;

/// <summary>
///     The public post projection (feeds, post detail, profile history, search) carries <c>editedAt</c> (#481);
///     client-v2 reads an explicit null as "never edited", so leaving it out would hide real edits.
/// </summary>
[Collection(PostgresTestGroup.Name)]
public sealed class EditedAtProjectionTests(PostgresFixture database)
{
    [Fact]
    public async Task PublicPostProjection_CarriesTheAuthorEditTime()
    {
        var id = Guid.NewGuid().ToString("N");
        var edited = new DateTime(2026, 12, 1, 10, 0, 0, DateTimeKind.Utc);
        await using (var db = database.CreateContext())
        {
            var user = new User
            {
                Id = id + "-account", ProviderId = id, Email = id + "@edited.test", Username = id, FirstName = "E",
                LastName = "Author"
            };
            var author = new Profile
            {
                Id = id, User = user, UserId = user.Id, Email = user.Email, Username = id, FirstName = "E",
                LastName = "Author"
            };
            db.AddRange(author,
                new Post { Id = id + "-edited", AuthorId = id, Title = "T", Content = "C", UpdatedAt = edited },
                new Post { Id = id + "-fresh", AuthorId = id, Title = "T", Content = "C" });
            await db.SaveChangesAsync();
        }

        await using var read = database.CreateContext();
        var posts = await read.PublicPosts().Where(p => p.AuthorId == id)
            .SelectPublicPostResponse(null, read.PublicComments())
            .ToListAsync();

        var editedPost = posts.Single(p => p.Id == id + "-edited");
        editedPost.EditedAt.ShouldBe(edited);
        editedPost.LastModified.ShouldBe(edited);
        posts.Single(p => p.Id == id + "-fresh").EditedAt.ShouldBeNull();
    }
}
