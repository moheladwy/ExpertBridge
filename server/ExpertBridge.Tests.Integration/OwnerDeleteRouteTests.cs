using System.Net;
using System.Security.Cryptography;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Tests.Integration;

/// <summary>Exercises the public DELETE contract through routing, bearer authentication and PostgreSQL.</summary>
[Collection(PostgresTestGroup.Name)]
public sealed class OwnerDeleteRouteTests(PostgresFixture database)
{
    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task BoundOwnerDeletionIsAuditedOnceAndOnlyTheVerifiedUserIdIsRecorded(ContentDeletionTargetKind kind)
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var owner = await ProvisionAsync(api);
        var other = await ProvisionAsync(api);
        var (author, path, targetId) = await SeedAsync(kind, owner);
        var injectedOperation = Guid.NewGuid();
        var extraneousFields = $"?actorId={author.Id}&subject={owner.Subject}&operationId={injectedOperation}";
        // A second signed identity still resolves to its own account, even if its token email now equals the owner's.
        var nonOwner = api.Token(other.Subject, owner.Email);
        await ExpectAsync(api, path + extraneousFields, nonOwner, HttpStatusCode.NoContent);
        await ExpectAsync(api, path + "-missing", nonOwner, HttpStatusCode.NoContent);
        await AssertUnaffectedAsync(kind, targetId);

        var ownerToken = api.Token(owner.Subject, $"changed-{owner.Email}");
        await ExpectAsync(api, path + $"?actorId={other.Subject}&operationId={injectedOperation}", ownerToken,
            HttpStatusCode.NoContent);
        await ExpectAsync(api, path, ownerToken, HttpStatusCode.NoContent);
        await ExpectAsync(api, path, nonOwner, HttpStatusCode.NoContent);

        await using var db = database.CreateContext();
        var audit = await db.ContentDeletionAuditEvents.Where(e => e.TargetId == targetId).SingleAsync();
        audit.TargetKind.ShouldBe(kind);
        audit.ActorType.ShouldBe(ContentDeletionActorType.User);
        audit.ActorId.ShouldBe(author.Id);
        audit.ActorId.ShouldNotBe(owner.Subject);
        audit.OperationId.ShouldNotBe(injectedOperation);
        audit.OperationId.ShouldNotBe(Guid.Empty);
        IContentWithDeletionAudit actual = kind == ContentDeletionTargetKind.Post
            ? await db.Posts.IgnoreQueryFilters().SingleAsync(p => p.Id == targetId)
            : await db.Comments.IgnoreQueryFilters().SingleAsync(c => c.Id == targetId);
        actual.IsDeleted.ShouldBeTrue();
        actual.CurrentDeletionEventId.ShouldBe(audit.Id);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task AVerifiedTokenMatchingBothLegacyEmailAndProviderIdDoesNotAuthorizeDeletion(ContentDeletionTargetKind kind)
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var legacy = NewAccount();
        var (_, path, targetId) = await SeedAsync(kind, legacy, seedLegacy: true);
        var token = api.Token(legacy.Subject, legacy.Email);
        using var sync = await api.PutUserAsync(token, legacy.Email, legacy.Subject);
        sync.StatusCode.ShouldBe(HttpStatusCode.OK, await sync.Content.ReadAsStringAsync());

        await ExpectAsync(api, path, token, HttpStatusCode.Unauthorized);
        await ExpectAsync(api, path + "-missing", token, HttpStatusCode.Unauthorized);
        await AssertUnaffectedAsync(kind, targetId);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task OnlyValidBearerAuthenticationReachesEitherDeleteAction(ContentDeletionTargetKind kind)
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var owner = await ProvisionAsync(api);
        var (_, path, targetId) = await SeedAsync(kind, owner);
        using var unrelatedSigningKey = RSA.Create(2048);
        string?[] rejected = [
            null,
            api.Token(owner.Subject, owner.Email, issuer: "https://securetoken.google.com/unrelated"),
            api.Token(owner.Subject, owner.Email, audience: "unrelated"),
            api.Token(owner.Subject, owner.Email, expires: DateTime.UtcNow.AddHours(-1)),
            api.Token(owner.Subject, owner.Email, key: unrelatedSigningKey),
            api.Token(null, owner.Email),
            api.Token(owner.Subject, owner.Email, emailVerified: false)
        ];
        foreach (var token in rejected)
        {
            await ExpectAsync(api, path, token, HttpStatusCode.Unauthorized);
        }

        await AssertUnaffectedAsync(kind, targetId);
    }

    private static async Task ExpectAsync(OwnerDeleteApi api, string path, string? token, HttpStatusCode expected)
    {
        using var response = await api.SendAsync(HttpMethod.Delete, path, token);
        var body = await response.Content.ReadAsStringAsync();
        response.StatusCode.ShouldBe(expected, body);
        if (expected == HttpStatusCode.NoContent)
        {
            body.ShouldBeEmpty();
            response.Headers.CacheControl?.NoStore.ShouldBeTrue();
        }
    }

    private async Task AssertUnaffectedAsync(ContentDeletionTargetKind kind, string targetId)
    {
        await using var db = database.CreateContext();
        (await db.ContentDeletionAuditEvents.AnyAsync(e => e.TargetId == targetId)).ShouldBeFalse();
        var active = kind == ContentDeletionTargetKind.Post
            ? await db.Posts.AnyAsync(p => p.Id == targetId)
            : await db.Comments.AnyAsync(c => c.Id == targetId);
        active.ShouldBeTrue();
    }

    private async Task<(User Author, string Path, string TargetId)> SeedAsync(ContentDeletionTargetKind kind,
        Account account, bool seedLegacy = false)
    {
        await using var db = database.CreateContext();
        var user = seedLegacy
            ? new User { Email = account.Email, Username = account.Subject, ProviderId = account.Subject,
                FirstName = "Legacy", LastName = "Owner", IsEmailVerified = true }
            : await db.Users.Include(u => u.Profile).SingleAsync(u => u.Email == account.Email);
        var profile = seedLegacy
            ? new Profile { User = user, Email = user.Email, Username = user.Username,
                FirstName = user.FirstName, LastName = user.LastName }
            : user.Profile;
        var post = new Post { Author = profile, AuthorId = profile.Id, Title = "title", Content = "post" };
        var comment = new Comment { Author = profile, AuthorId = profile.Id, Post = post, Content = "comment" };
        db.Add(comment);
        await db.SaveChangesAsync();
        return kind == ContentDeletionTargetKind.Post
            ? (user, $"/api/posts/{post.Id}", post.Id)
            : (user, $"/api/comments/{comment.Id}", comment.Id);
    }

    private static async Task<Account> ProvisionAsync(OwnerDeleteApi api)
    {
        var account = NewAccount();
        using var response = await api.PutUserAsync(api.Token(account.Subject, account.Email), account.Email, account.Subject);
        response.StatusCode.ShouldBe(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        return account;
    }

    private static Account NewAccount()
    {
        var subject = Guid.NewGuid().ToString("N");
        return new Account(subject, $"{subject}@example.test");
    }

    private sealed record Account(string Subject, string Email);
}