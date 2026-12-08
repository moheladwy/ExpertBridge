// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace ExpertBridge.Tests.Integration;

/// <summary>Verifies the audit schema on the same PostgreSQL provider and migrations used by the app.</summary>
[Collection(PostgresTestGroup.Name)]
public sealed class ContentDeletionAuditSchemaTests(PostgresFixture database)
{
    /// <summary>Persists audit history outside both content rows, while retaining one current-state projection per row.</summary>
    [Fact]
    public async Task Migration_AddsSharedAuditStoreAndCurrentDeletionFields()
    {
        await using var db = database.CreateContext();
        var auditTables = await db.Database.SqlQuery<int>($"""
            SELECT count(*)::integer AS "Value"
            FROM information_schema.tables
            WHERE table_schema = current_schema() AND table_name = 'ContentDeletionAuditEvents'
            """).SingleAsync();
        auditTables.ShouldBe(1);

        foreach (var target in new[] { typeof(Post), typeof(Comment) })
        {
            var entity = db.Model.FindEntityType(target)!;
            entity.FindProperty("DeletedBy").ShouldNotBeNull();
            entity.FindProperty("DeletedByActorId").ShouldNotBeNull();
            entity.FindProperty("DeletionReason").ShouldNotBeNull();
            entity.FindProperty("CurrentDeletionEventId")!.IsConcurrencyToken.ShouldBeTrue();
            entity.FindProperty("IsDeleted")!.IsConcurrencyToken.ShouldBeTrue();
            entity.FindProperty("CanBeRestored").ShouldBeNull();
        }

        db.Database.HasPendingModelChanges().ShouldBeFalse();
    }

    /// <summary>A restore can reference only an eligible deletion for the exact target.</summary>
    [Theory]
    [InlineData(true, false, ContentDeletionActorType.Ai)]
    [InlineData(false, true, ContentDeletionActorType.Ai)]
    [InlineData(false, false, ContentDeletionActorType.User)]
    public async Task Store_RejectsRestoreForDifferentTargetOrUserDeletion(
        bool wrongId, bool wrongKind, ContentDeletionActorType actorType)
    {
        var target = Guid.NewGuid().ToString();
        var deletion = Event(ContentDeletionTargetKind.Post, target, ContentDeletionAction.Delete, actorType);
        await using var db = database.CreateContext();
        db.ContentDeletionAuditEvents.Add(deletion);
        await db.SaveChangesAsync();

        db.ContentDeletionAuditEvents.Add(Event(
            wrongKind ? ContentDeletionTargetKind.Comment : ContentDeletionTargetKind.Post,
            wrongId ? Guid.NewGuid().ToString() : target, ContentDeletionAction.Restore,
            ContentDeletionActorType.Admin, deletion.Id));
        var failure = await Should.ThrowAsync<DbUpdateException>(() => db.SaveChangesAsync());
        failure.InnerException.ShouldBeOfType<PostgresException>().SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
    }

    /// <summary>History remains readable after a restore and cannot be updated or removed through ordinary DML.</summary>
    [Fact]
    public async Task Store_PreservesBothEventsAndRejectsMutation()
    {
        var target = Guid.NewGuid().ToString();
        var deletion = Event(ContentDeletionTargetKind.Comment, target, ContentDeletionAction.Delete,
            ContentDeletionActorType.Admin);
        var restore = Event(ContentDeletionTargetKind.Comment, target, ContentDeletionAction.Restore,
            ContentDeletionActorType.Admin, deletion.Id);
        await using (var db = database.CreateContext())
        {
            db.ContentDeletionAuditEvents.AddRange(deletion, restore);
            await db.SaveChangesAsync();
        }

        await using var readDb = database.CreateContext();
        var history = readDb.ContentDeletionAuditEvents.Where(e => e.TargetId == target);
        (await history.CountAsync()).ShouldBe(2);
        var update = await Should.ThrowAsync<PostgresException>(() =>
            history.ExecuteUpdateAsync(s => s.SetProperty(e => e.Reason, "replacement")));
        update.SqlState.ShouldBe(PostgresErrorCodes.InsufficientPrivilege);
        var delete = await Should.ThrowAsync<PostgresException>(() =>
            history.Where(e => e.Id == restore.Id).ExecuteDeleteAsync());
        delete.SqlState.ShouldBe(PostgresErrorCodes.InsufficientPrivilege);
        (await history.CountAsync()).ShouldBe(2);
    }

    /// <summary>
    ///     Ordinary DML cannot hide or unhide content outside an audited transition: a hide needs a current deletion
    ///     event and an unhide must clear a current audited deletion whose restore event was recorded first.
    /// </summary>
    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task Store_RejectsUnauditedVisibilityChanges(ContentDeletionTargetKind kind)
    {
        var (post, comment) = await SeedAsync();
        var id = kind == ContentDeletionTargetKind.Post ? post : comment;
        var table = kind == ContentDeletionTargetKind.Post ? "Posts" : "Comments";
        await using var db = database.CreateContext();

        await ShouldRejectAsync(db, $"""UPDATE "{table}" SET "IsDeleted" = true, "DeletedAt" = now() WHERE "Id" = @id""", id);
        var hide = await HideAsync(db, kind, id);
        await ShouldRejectAsync(db, $"""
            UPDATE "{table}" SET "IsDeleted" = false, "DeletedAt" = NULL, "DeletedBy" = NULL, "DeletedByActorId" = NULL,
                "DeletionReason" = NULL, "CurrentDeletionEventId" = NULL WHERE "Id" = @id
            """, id);
        await ShouldRejectAsync(db, $"""
            UPDATE "{table}" SET "DeletedBy" = NULL, "DeletedByActorId" = NULL, "DeletionReason" = NULL,
                "CurrentDeletionEventId" = NULL WHERE "Id" = @id
            """, id);
        (await CurrentDeletionAsync(db, kind, id)).ShouldBe(hide);

        // A restore event for a different deletion does not authorize clearing this one.
        var other = await SeedAsync();
        var otherId = kind == ContentDeletionTargetKind.Post ? other.Post : other.Comment;
        var unrelated = await HideAsync(db, kind, otherId);
        db.ContentDeletionAuditEvents.Add(Event(kind, otherId, ContentDeletionAction.Restore, ContentDeletionActorType.Admin, unrelated));
        await db.SaveChangesAsync();
        await ShouldRejectAsync(db, $"""
            UPDATE "{table}" SET "IsDeleted" = false, "DeletedAt" = NULL, "DeletedBy" = NULL, "DeletedByActorId" = NULL,
                "DeletionReason" = NULL, "CurrentDeletionEventId" = NULL WHERE "Id" = @id
            """, id);
        (await CurrentDeletionAsync(db, kind, id)).ShouldBe(hide);
    }

    /// <summary>Ordinary inserts cannot create already-hidden content without a current deletion event either.</summary>
    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task Store_RejectsInsertingHiddenContentWithoutACurrentDeletion(ContentDeletionTargetKind kind)
    {
        var (post, _) = await SeedAsync();
        await using var db = database.CreateContext();
        var author = await db.Posts.Where(p => p.Id == post).Select(p => p.AuthorId).SingleAsync();
        BaseModel Row(bool hidden) => kind == ContentDeletionTargetKind.Post
            ? new Post { AuthorId = author, Title = "t", Content = "c", IsDeleted = hidden }
            : new Comment { AuthorId = author, PostId = post, Content = "c", IsDeleted = hidden };

        var hidden = Row(true);
        db.Add(hidden);
        var failure = await Should.ThrowAsync<DbUpdateException>(() => db.SaveChangesAsync());
        var error = failure.InnerException.ShouldBeOfType<PostgresException>();
        error.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
        error.MessageText.ShouldContain("audited");
        db.ChangeTracker.Clear();

        // Visible inserts are unaffected, and only the superuser legacy fixture can still seed a pre-audit hidden row.
        db.Add(Row(false));
        (await db.SaveChangesAsync()).ShouldBe(1);
        var legacy = Row(true);
        db.Add(legacy);
        (await LegacyVisibility.WriteAsync(db, () => db.SaveChangesAsync())).ShouldBe(1);
        db.ChangeTracker.Clear();
        var rows = kind == ContentDeletionTargetKind.Post
            ? await db.Posts.IgnoreQueryFilters().Where(p => p.Id == hidden.Id || p.Id == legacy.Id)
                .Select(p => new { p.Id, p.IsDeleted, p.CurrentDeletionEventId }).ToListAsync()
            : await db.Comments.IgnoreQueryFilters().Where(c => c.Id == hidden.Id || c.Id == legacy.Id)
                .Select(c => new { c.Id, c.IsDeleted, c.CurrentDeletionEventId }).ToListAsync();
        var seeded = rows.ShouldHaveSingleItem();
        seeded.Id.ShouldBe(legacy.Id);
        seeded.IsDeleted.ShouldBeTrue();
        seeded.CurrentDeletionEventId.ShouldBeNull();
    }

    /// <summary>A pre-audit hide stays hidden: there is no audited event a restore could reference.</summary>
    [Fact]
    public async Task Store_KeepsLegacyUnknownHidesHidden()
    {
        var (post, comment) = await SeedAsync();
        await using var db = database.CreateContext();
        (await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Post, post)).ShouldBe(1);
        (await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Comment, comment)).ShouldBe(1);
        await ShouldRejectAsync(db, """UPDATE "Posts" SET "IsDeleted" = false WHERE "Id" = @id""", post);
        await ShouldRejectAsync(db, """UPDATE "Comments" SET "IsDeleted" = false, "DeletedAt" = NULL WHERE "Id" = @id""", comment);
        // Unrelated maintenance of a legacy hidden row is still allowed.
        (await db.Posts.IgnoreQueryFilters().Where(p => p.Id == post)
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.IsProcessed, true))).ShouldBe(1);
        (await db.Posts.IgnoreQueryFilters().AnyAsync(p => p.Id == post && p.IsDeleted && p.CurrentDeletionEventId == null)).ShouldBeTrue();
    }

    private static async Task ShouldRejectAsync(ExpertBridgeDbContext db, string sql, string id)
    {
        var error = await Should.ThrowAsync<PostgresException>(() =>
            db.Database.ExecuteSqlRawAsync(sql, new NpgsqlParameter("id", id)));
        error.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
        error.MessageText.ShouldContain("audited");
    }

    private static Task<Guid?> CurrentDeletionAsync(ExpertBridgeDbContext db, ContentDeletionTargetKind kind, string id) =>
        kind == ContentDeletionTargetKind.Post
            ? db.Posts.IgnoreQueryFilters().Where(p => p.Id == id).Select(p => p.CurrentDeletionEventId).SingleAsync()
            : db.Comments.IgnoreQueryFilters().Where(c => c.Id == id).Select(c => c.CurrentDeletionEventId).SingleAsync();

    private async Task<Guid> HideAsync(ExpertBridgeDbContext db, ContentDeletionTargetKind kind, string id)
    {
        var command = new ModerationContentCommand(new FixtureContextFactory(database));
        var generation = kind == ContentDeletionTargetKind.Post
            ? await db.Posts.Where(p => p.Id == id).Select(p => p.ModerationGeneration).SingleAsync()
            : await db.Comments.Where(c => c.Id == id).Select(c => c.ModerationGeneration).SingleAsync();
        var result = await ModerationTestHides.AiAsync(command, kind, id, generation, TrustedModerationActor.FromConfiguredAi("schema-ai"));
        result.Status.ShouldBe(ModerationContentStatus.Applied);
        return result.EventId!.Value;
    }

    private async Task<(string Post, string Comment)> SeedAsync()
    {
        await using var db = database.CreateContext();
        var unique = Guid.NewGuid().ToString("N");
        var user = new User { Email = $"{unique}@example.test", Username = unique, ProviderId = unique, FirstName = "A", LastName = "B" };
        var profile = new Profile { User = user, Email = user.Email, Username = unique, FirstName = "A", LastName = "B" };
        var post = new Post { Author = profile, AuthorId = profile.Id, Title = "title", Content = "body" };
        var comment = new Comment { Author = profile, AuthorId = profile.Id, Post = post, Content = "comment" };
        db.Add(comment);
        await db.SaveChangesAsync();
        return (post.Id, comment.Id);
    }

    private sealed class FixtureContextFactory(PostgresFixture fixture) : IDbContextFactory<ExpertBridgeDbContext>
    {
        public ExpertBridgeDbContext CreateDbContext() => fixture.CreateContext();
    }

    private static ContentDeletionAuditEvent Event(ContentDeletionTargetKind kind, string target,
        ContentDeletionAction action, ContentDeletionActorType actorType, Guid? restores = null) => new()
    {
        Id = Guid.NewGuid(),
        OperationId = Guid.NewGuid(),
        TargetKind = kind,
        TargetId = target,
        Action = action,
        ActorType = actorType,
        ActorId = "fixture-actor",
        OccurredAt = DateTime.UtcNow,
        RestoresDeletionEventId = restores
    };
}
