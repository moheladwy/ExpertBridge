// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;

namespace ExpertBridge.Application.Services;

/// <summary>Internal outcomes for a trusted host invoking an owner deletion.</summary>
public enum OwnerDeleteContentResult
{
    /// <summary>The owner's deletion took effect, or the target was already gone from the caller's view.</summary>
    NoContent,

    /// <summary>The active target is not owned by the caller.</summary>
    Forbidden,

    /// <summary>The trusted caller reused an operation ID for a different transition or its state no longer matches.</summary>
    OperationConflict
}

/// <summary>Records an owner's privacy decision without rewriting the content or its dependents.</summary>
public sealed class OwnerDeleteContentCommand(IDbContextFactory<ExpertBridgeDbContext> contextFactory,
    TimeProvider? clock = null)
{
    private const int MaxWriteAttempts = 5;

    /// <summary>Deletes a post or comment on behalf of its current author.</summary>
    /// <remarks>
    /// The host must supply an already verified stable application User.Id and a server-generated operation ID;
    /// neither value is a request binding. The command separately checks current ownership.
    /// </remarks>
    public Task<OwnerDeleteContentResult> ExecuteAsync(ContentDeletionTargetKind kind, string targetId,
        string verifiedUserId, Guid operationId, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(targetId);
        ArgumentException.ThrowIfNullOrWhiteSpace(verifiedUserId);
        if (operationId == Guid.Empty)
        {
            throw new ArgumentException("An operation ID is required.", nameof(operationId));
        }

        var operation = new Operation(kind, targetId, verifiedUserId, operationId);
        return kind switch
        {
            ContentDeletionTargetKind.Post => ExecuteAsync<Post>(operation, cancellationToken),
            ContentDeletionTargetKind.Comment => ExecuteAsync<Comment>(operation, cancellationToken),
            _ => throw new ArgumentOutOfRangeException(nameof(kind))
        };
    }

    private async Task<OwnerDeleteContentResult> ExecuteAsync<T>(Operation operation, CancellationToken ct)
        where T : BaseModel, IContentWithDeletionAudit
    {
        await using var strategyContext = await contextFactory.CreateDbContextAsync(ct);
        var strategy = strategyContext.Database.CreateExecutionStrategy();
        return await strategy.ExecuteAsync(operation,
            (_, state, token) => DeleteWithConcurrencyRetryAsync<T>(state, token),
            (_, state, token) => VerifyCommitAsync<T>(state, token), ct);
    }

    private async Task<OwnerDeleteContentResult> DeleteWithConcurrencyRetryAsync<T>(Operation operation,
        CancellationToken ct) where T : BaseModel, IContentWithDeletionAudit
    {
        for (var attempt = 0; attempt < MaxWriteAttempts; attempt++)
        {
            var result = await TryDeleteAsync<T>(operation, ct);
            if (result is { } completed)
            {
                return completed;
            }
        }

        throw new DbUpdateConcurrencyException("Content kept changing during owner deletion.");
    }

    private async Task<OwnerDeleteContentResult?> TryDeleteAsync<T>(Operation operation, CancellationToken ct)
        where T : BaseModel, IContentWithDeletionAudit
    {
        await using var db = await contextFactory.CreateDbContextAsync(ct);
        var target = Target<T>(db, operation.TargetId);
        var ownedProfiles = OwnerProfiles(db, operation.UserId);
        // Read the operation before the target so a matching committed event cannot be paired with older row state.
        var prior = await ReadOperationAsync(db, operation.Id, ct);
        var current = await ReadStateAsync(target, ownedProfiles, ct);
        if (current is null || (!current.IsOwner && current.IsDeleted))
        {
            return OwnerDeleteContentResult.NoContent;
        }

        if (!current.IsOwner)
        {
            return OwnerDeleteContentResult.Forbidden;
        }

        if (prior is not null)
        {
            return IsCommittedOperation(operation, prior, current)
                ? OwnerDeleteContentResult.NoContent
                : OwnerDeleteContentResult.OperationConflict;
        }

        if (current.IsDeleted && current.DeletedBy == ContentDeletionActorType.User)
        {
            return OwnerDeleteContentResult.NoContent;
        }

        var deletion = new ContentDeletionAuditEvent
        {
            Id = Guid.NewGuid(), OperationId = operation.Id, TargetKind = operation.Kind,
            TargetId = operation.TargetId, ActorType = ContentDeletionActorType.User, ActorId = operation.UserId,
            Action = ContentDeletionAction.Delete, OccurredAt = (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime
        };

        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        db.ContentDeletionAuditEvents.Add(deletion);
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException e) when (e.InnerException is PostgresException
            { SqlState: PostgresErrorCodes.UniqueViolation, ConstraintName: "IX_ContentDeletionAuditEvents_OperationId" })
        {
            // A concurrent use of this key committed. Discard this context and re-authorize before treating it as replay.
            return null;
        }

        // Update only the deletion projection. No graph is loaded and BaseModel's modification stamp is not touched.
        var written = await target.Where(c => c.IsDeleted == current.IsDeleted &&
                c.CurrentDeletionEventId == current.EventId &&
                ownedProfiles.Any(p => p.Id == EF.Property<string>(c, nameof(Post.AuthorId))))
            .ExecuteUpdateAsync(s => s
                .SetProperty(c => c.IsDeleted, true)
                .SetProperty(c => c.DeletedAt, deletion.OccurredAt)
                .SetProperty(c => c.DeletedBy, deletion.ActorType)
                .SetProperty(c => c.DeletedByActorId, deletion.ActorId)
                .SetProperty(c => c.DeletionReason, deletion.Reason)
                .SetProperty(c => c.CurrentDeletionEventId, deletion.Id), ct);
        if (written != 1)
        {
            // Disposal rolls back the losing event. Retry against fresh ownership and deletion state.
            return null;
        }

        await transaction.CommitAsync(ct);
        return OwnerDeleteContentResult.NoContent;
    }

    private async Task<ExecutionResult<OwnerDeleteContentResult>> VerifyCommitAsync<T>(Operation operation,
        CancellationToken ct) where T : BaseModel, IContentWithDeletionAudit
    {
        await using var db = await contextFactory.CreateDbContextAsync(ct);
        var prior = await ReadOperationAsync(db, operation.Id, ct);
        var current = prior is null ? null : await ReadStateAsync(Target<T>(db, operation.TargetId),
            OwnerProfiles(db, operation.UserId), ct);
        return new ExecutionResult<OwnerDeleteContentResult>(IsCommittedOperation(operation, prior, current),
            OwnerDeleteContentResult.NoContent);
    }

    private static bool IsCommittedOperation(Operation operation, ContentDeletionAuditEvent? prior, State? current) =>
        prior is not null && current is { IsOwner: true, IsDeleted: true, DeletedBy: ContentDeletionActorType.User } &&
        current.EventId == prior.Id && prior.TargetKind == operation.Kind && prior.TargetId == operation.TargetId &&
        prior.ActorId == operation.UserId && prior.ActorType == ContentDeletionActorType.User &&
        prior.Action == ContentDeletionAction.Delete;

    private static Task<ContentDeletionAuditEvent?> ReadOperationAsync(ExpertBridgeDbContext db, Guid id,
        CancellationToken ct) => db.ContentDeletionAuditEvents.AsNoTracking().SingleOrDefaultAsync(e => e.OperationId == id, ct);

    private static IQueryable<T> Target<T>(ExpertBridgeDbContext db, string id)
        where T : BaseModel, IContentWithDeletionAudit => db.Set<T>().IgnoreQueryFilters().Where(c => c.Id == id);

    // The target query bypasses filters to allow an owner to act on hidden content. Keep ownership explicitly scoped to live accounts/profiles.
    private static IQueryable<Profile> OwnerProfiles(ExpertBridgeDbContext db, string userId) =>
        db.Profiles.Where(p => p.UserId == userId && !p.IsDeleted && !p.User.IsDeleted);

    private static Task<State?> ReadStateAsync<T>(IQueryable<T> target, IQueryable<Profile> profiles, CancellationToken ct)
        where T : BaseModel, IContentWithDeletionAudit => target.Select(c => new State(c.IsDeleted, c.DeletedBy,
            c.CurrentDeletionEventId, profiles.Any(p => p.Id == EF.Property<string>(c, nameof(Post.AuthorId)))))
        .SingleOrDefaultAsync(ct);

    private sealed record Operation(ContentDeletionTargetKind Kind, string TargetId, string UserId, Guid Id);

    private sealed record State(bool IsDeleted, ContentDeletionActorType? DeletedBy, Guid? EventId, bool IsOwner);
}
