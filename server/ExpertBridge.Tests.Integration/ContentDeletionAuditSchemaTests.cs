// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Posts;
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
