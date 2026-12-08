// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Admin.Services;
using ExpertBridge.Core.Entities.ManyToManyRelationships.PostTags;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Tags;
using ExpertBridge.Core.Entities.Users;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Tests.Integration;

/// <summary>The ordinary Admin Posts list pages and filters public posts in PostgreSQL.</summary>
[Collection(PostgresTestGroup.Name)]
public sealed class AdminPublicPostsTests(PostgresFixture database)
{
    [Fact]
    public async Task PagesAndCountsOnlyEffectivelyPublicPostsInTheDatabase()
    {
        var marker = Guid.NewGuid().ToString("N");
        var seed = await SeedAsync(marker);
        var recorder = new SqlCommandRecorder();
        await using var db = database.CreateContext(recorder);

        var first = await AdminPublicPosts.ReadPageAsync(db, marker, 0, 2);
        first.Total.ShouldBe(3);
        first.Items.Select(p => p.Id).ShouldBe([seed.Newest, seed.Middle]);
        recorder.Commands.ShouldContain(sql => sql.Contains("LIMIT", StringComparison.Ordinal) &&
            sql.Contains("OFFSET", StringComparison.Ordinal));
        var second = await AdminPublicPosts.ReadPageAsync(db, marker, 2, 2);
        second.Total.ShouldBe(3);
        second.Items.Select(p => p.Id).ShouldBe([seed.Oldest]);
        second.Items.Single().Tags.ShouldContain(t => t.EnglishName == $"tag-{marker}");
        second.Items.Single().Author.Username.ShouldBe($"author-{marker}");
    }

    [Theory]
    [InlineData("title")]
    [InlineData("author")]
    [InlineData("tag")]
    [InlineData("id")]
    public async Task SearchMatchesTitleAuthorTagOrIdCaseInsensitively(string field)
    {
        var marker = Guid.NewGuid().ToString("N");
        var seed = await SeedAsync(marker);
        await using var db = database.CreateContext();
        var term = field switch
        {
            "title" => $"MIDDLE-{marker}".ToUpperInvariant(),
            "author" => $"AUTHOR-{marker}".ToUpperInvariant(),
            "tag" => $"Tag-{marker}",
            _ => seed.Middle
        };
        var page = await AdminPublicPosts.ReadPageAsync(db, term, 0, 10);
        var expected = field switch
        {
            "title" or "id" => new[] { seed.Middle },
            "tag" => [seed.Oldest],
            _ => [seed.Newest, seed.Middle, seed.Oldest]
        };
        page.Items.Select(p => p.Id).ShouldBe(expected);
        page.Total.ShouldBe(expected.Length);
        (await AdminPublicPosts.ReadPageAsync(db, $"%{marker}", 0, 10)).Total.ShouldBe(0); // Wildcards are literal.
    }

    private async Task<(string Newest, string Middle, string Oldest)> SeedAsync(string marker)
    {
        await using var db = database.CreateContext();
        Profile Author(string name)
        {
            var user = new User { Email = $"{name}@example.test", Username = name, ProviderId = name, FirstName = "First", LastName = "Last" };
            return new Profile { User = user, Email = user.Email, Username = name, FirstName = "First", LastName = "Last" };
        }
        var author = Author($"author-{marker}");
        var banned = Author($"banned-{marker}");
        banned.IsBanned = true;
        var now = DateTime.UtcNow;
        Post Post(Profile by, string title) => new()
        {
            Author = by, AuthorId = by.Id, Title = $"{title}-{marker}", Content = "body"
        };
        var newest = Post(author, "newest");
        var middle = Post(author, "middle");
        var oldest = Post(author, "oldest");
        var bannedPost = Post(banned, "banned");
        var tag = new Tag { EnglishName = $"tag-{marker}", ArabicName = $"وسم-{marker}", Description = "tag" };
        db.AddRange(newest, middle, oldest, bannedPost, new PostTag { Post = oldest, Tag = tag });
        await db.SaveChangesAsync();
        // Inserts are stamped by the context; set a deterministic order (ahead of other fixtures) afterwards.
        foreach (var (post, minutes) in new[] { (newest, 3), (middle, 2), (oldest, 1), (bannedPost, 4) })
            (await db.Posts.Where(p => p.Id == post.Id).ExecuteUpdateAsync(s => s
                .SetProperty(p => p.CreatedAt, now.AddYears(2).AddMinutes(minutes)))).ShouldBe(1);
        return (newest.Id, middle.Id, oldest.Id);
    }
}
