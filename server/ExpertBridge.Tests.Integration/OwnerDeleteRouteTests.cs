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
    public async Task WithTheFallbackSwitchOffAVerifiedLegacyEmailDoesNotAuthorizeDeletion(ContentDeletionTargetKind kind)
    {
        await using var api = await OwnerDeleteApi.StartAsync(database, allowVerifiedEmailFallback: false);
        var legacy = NewAccount();
        var (_, path, targetId) = await SeedAsync(kind, legacy, seedLegacy: true);
        var token = api.Token(legacy.Subject, legacy.Email);
        using var sync = await api.PutUserAsync(token, legacy.Email, legacy.Subject);
        sync.StatusCode.ShouldBe(HttpStatusCode.OK, await sync.Content.ReadAsStringAsync());

        await ExpectAsync(api, path, token, HttpStatusCode.Forbidden);
        await ExpectAsync(api, path + "-missing", token, HttpStatusCode.Forbidden);
        await AssertUnaffectedAsync(kind, targetId);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task ByDefaultAnUnboundOwnerWithAUniqueVerifiedEmailDeletesWithAnAuditedUserId(ContentDeletionTargetKind kind)
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var legacy = NewAccount();
        var (author, path, targetId) = await SeedAsync(kind, legacy, seedLegacy: true);
        // Another unbound account's verified email resolves only that account, which does not own the target.
        var stranger = NewAccount();
        var strangerProvider = await SeedLegacyUserAsync(stranger.Email);
        await ExpectAsync(api, path, api.Token(strangerProvider, stranger.Email), HttpStatusCode.NoContent);
        await AssertUnaffectedAsync(kind, targetId);

        // Request fields never establish the actor: only the verified token email (exact) and a consistent subject do.
        var token = api.Token(legacy.Subject, legacy.Email);
        await ExpectAsync(api, path + $"?actorId={stranger.Subject}&email={stranger.Email}", token, HttpStatusCode.NoContent);

        await using var db = database.CreateContext();
        var audit = await db.ContentDeletionAuditEvents.Where(e => e.TargetId == targetId).SingleAsync();
        audit.TargetKind.ShouldBe(kind);
        audit.Action.ShouldBe(ContentDeletionAction.Delete);
        audit.ActorType.ShouldBe(ContentDeletionActorType.User);
        audit.ActorId.ShouldBe(author.Id);
        IContentWithDeletionAudit actual = kind == ContentDeletionTargetKind.Post
            ? await db.Posts.IgnoreQueryFilters().SingleAsync(p => p.Id == targetId)
            : await db.Comments.IgnoreQueryFilters().SingleAsync(c => c.Id == targetId);
        actual.IsDeleted.ShouldBeTrue();
        actual.CurrentDeletionEventId.ShouldBe(audit.Id);
        // The fallback never creates a binding.
        (await db.Set<FirebaseIdentityBinding>().AnyAsync(b => b.UserId == author.Id)).ShouldBeFalse();
    }

    public enum FallbackRejection
    {
        UnverifiedEmail, AmbiguousEmail, DeletedAccount, NoAccount, AccountBoundElsewhere,
        DeletedTwin, DeletedCaseVariantTwin, CaseVariantToken, ProviderIdMismatch
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, FallbackRejection.UnverifiedEmail)]
    [InlineData(ContentDeletionTargetKind.Post, FallbackRejection.AmbiguousEmail)]
    [InlineData(ContentDeletionTargetKind.Post, FallbackRejection.DeletedAccount)]
    [InlineData(ContentDeletionTargetKind.Post, FallbackRejection.NoAccount)]
    [InlineData(ContentDeletionTargetKind.Post, FallbackRejection.AccountBoundElsewhere)]
    [InlineData(ContentDeletionTargetKind.Comment, FallbackRejection.AmbiguousEmail)]
    [InlineData(ContentDeletionTargetKind.Comment, FallbackRejection.DeletedAccount)]
    [InlineData(ContentDeletionTargetKind.Comment, FallbackRejection.AccountBoundElsewhere)]
    [InlineData(ContentDeletionTargetKind.Post, FallbackRejection.DeletedTwin)]
    [InlineData(ContentDeletionTargetKind.Comment, FallbackRejection.DeletedTwin)]
    [InlineData(ContentDeletionTargetKind.Post, FallbackRejection.DeletedCaseVariantTwin)]
    [InlineData(ContentDeletionTargetKind.Post, FallbackRejection.CaseVariantToken)]
    [InlineData(ContentDeletionTargetKind.Comment, FallbackRejection.CaseVariantToken)]
    [InlineData(ContentDeletionTargetKind.Post, FallbackRejection.ProviderIdMismatch)]
    [InlineData(ContentDeletionTargetKind.Comment, FallbackRejection.ProviderIdMismatch)]
    public async Task TheEmailFallbackRejectsUnverifiedAmbiguousDeletedMissingOrBoundAccounts(ContentDeletionTargetKind kind,
        FallbackRejection rejection)
    {
        await using var api = await OwnerDeleteApi.StartAsync(database, allowVerifiedEmailFallback: true);
        Account owner;
        string path, targetId;
        if (rejection == FallbackRejection.AccountBoundElsewhere)
        {
            owner = await ProvisionAsync(api);
            (_, path, targetId) = await SeedAsync(kind, owner);
        }
        else
        {
            owner = NewAccount();
            User author;
            (author, path, targetId) = await SeedAsync(kind, owner, seedLegacy: true);
            if (rejection == FallbackRejection.AmbiguousEmail)
            {
                await SeedLegacyUserAsync(owner.Email.ToUpperInvariant());
            }
            else if (rejection == FallbackRejection.DeletedTwin)
            {
                // A deleted account with the same email still makes the email ambiguous.
                await SeedLegacyUserAsync(owner.Email, deleted: true);
            }
            else if (rejection == FallbackRejection.DeletedCaseVariantTwin)
            {
                await SeedLegacyUserAsync(owner.Email.ToUpperInvariant(), deleted: true);
            }
            else if (rejection == FallbackRejection.DeletedAccount)
            {
                await using var db = database.CreateContext();
                (await db.Users.Where(u => u.Id == author.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(u => u.IsDeleted, true))).ShouldBe(1);
            }
        }

        var email = rejection switch
        {
            FallbackRejection.NoAccount => $"nobody-{owner.Email}",
            FallbackRejection.CaseVariantToken => owner.Email.ToUpperInvariant(),
            _ => owner.Email
        };
        // A signed identity that is not bound to any account. Unless the case is about the subject itself, its subject
        // matches the legacy ProviderId so that only the named condition can cause the rejection.
        var subject = rejection is FallbackRejection.ProviderIdMismatch or FallbackRejection.AccountBoundElsewhere
            ? Guid.NewGuid().ToString("N") : owner.Subject;
        var token = api.Token(subject, email, emailVerified: rejection != FallbackRejection.UnverifiedEmail);
        // An unverified email is rejected as a bad session (bare 401); every other case is the coded 403.
        var expected = rejection == FallbackRejection.UnverifiedEmail ? HttpStatusCode.Unauthorized : HttpStatusCode.Forbidden;
        await ExpectAsync(api, path, token, expected);
        await ExpectAsync(api, path + "-missing", token, expected);
        await AssertUnaffectedAsync(kind, targetId);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Post, true)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    public async Task ABoundIdentityNeverFallsBackToAnotherAccountsEmail(ContentDeletionTargetKind kind, bool boundProfileDeleted)
    {
        await using var api = await OwnerDeleteApi.StartAsync(database, allowVerifiedEmailFallback: true);
        var bound = await ProvisionAsync(api);
        var legacy = NewAccount();
        var (_, path, targetId) = await SeedAsync(kind, legacy, seedLegacy: true);
        if (boundProfileDeleted)
        {
            await using var db = database.CreateContext();
            (await db.Profiles.Where(p => p.Email == bound.Email)
                .ExecuteUpdateAsync(set => set.SetProperty(p => p.IsDeleted, true))).ShouldBe(1);
        }

        // The token's identity is bound, so its email (now the legacy owner's) is never consulted.
        var token = api.Token(bound.Subject, legacy.Email);
        await ExpectAsync(api, path, token, boundProfileDeleted ? HttpStatusCode.Forbidden : HttpStatusCode.NoContent);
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
            api.Token(null, owner.Email)
        ];
        foreach (var token in rejected)
        {
            // Missing, expired or otherwise invalid sessions are a generic 401: the client asks to sign in again.
            await ExpectAsync(api, path, token, HttpStatusCode.Unauthorized);
        }

        // The global email-verified middleware rejects an unverified email first, also without the account code.
        await ExpectAsync(api, path, api.Token(owner.Subject, owner.Email, emailVerified: false), HttpStatusCode.Unauthorized);

        await AssertUnaffectedAsync(kind, targetId);
    }

    /// <summary>
    ///     The 403 code for a signed-in caller whose account cannot be resolved. A 401 always means a bad, expired or
    ///     unverified session and never carries it (#476).
    /// </summary>
    private const string VerificationRequired = "account_verification_required";

    private static async Task ExpectAsync(OwnerDeleteApi api, string path, string? token, HttpStatusCode expected)
    {
        using var response = await api.SendAsync(HttpMethod.Delete, path, token);
        var body = await response.Content.ReadAsStringAsync();
        response.StatusCode.ShouldBe(expected, body);
        if (expected == HttpStatusCode.Unauthorized)
        {
            body.ShouldNotContain(VerificationRequired);
        }
        if (expected == HttpStatusCode.Forbidden)
        {
            using var json = System.Text.Json.JsonDocument.Parse(body);
            json.RootElement.GetProperty("code").GetString().ShouldBe(VerificationRequired);
            json.RootElement.GetProperty("status").GetInt32().ShouldBe(403);
        }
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

    private async Task<string> SeedLegacyUserAsync(string email, bool deleted = false)
    {
        await using var db = database.CreateContext();
        var key = Guid.NewGuid().ToString("N");
        var user = new User { Email = email, Username = key, ProviderId = key, FirstName = "Legacy", LastName = "Twin",
            IsEmailVerified = true, IsDeleted = deleted };
        db.Profiles.Add(new Profile { User = user, Email = email, Username = key, FirstName = "Legacy", LastName = "Twin",
            IsDeleted = deleted });
        await db.SaveChangesAsync();
        return key;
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