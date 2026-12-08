// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Data;
using System.Text.Json;
using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;

namespace ExpertBridge.Application.Services;

/// <summary>Internal PostgreSQL moderation transitions and atomic AI decisions.</summary>
public sealed partial class ModerationContentCommand(IDbContextFactory<ExpertBridgeDbContext> contextFactory,
    IModerationMediaGate? mediaGate = null, IModerationMediaObjectVerifier? objectVerifier = null,
    TimeProvider? clock = null)
{
    /// <summary>Hide an active post or comment only at the generation actually reviewed by the trusted actor.</summary>
    /// <remarks>The host must supply an authorized actor, a checked reason code, and a stable internal operation ID.</remarks>
    public Task<ModerationContentResult> DeleteAsync(ContentDeletionTargetKind kind, string targetId,
        long expectedGeneration, TrustedModerationActor actor, string reasonCode, Guid operationId,
        CancellationToken cancellationToken = default)
    {
        Validate(kind, targetId, actor, reasonCode, operationId);
        RejectReservedReason(reasonCode);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(expectedGeneration);
        return ExecuteAsync(new Operation(kind, targetId, actor, reasonCode, operationId, expectedGeneration, null),
            cancellationToken);
    }

    /// <summary>Restore exactly the currently effective, eligible deletion, on behalf of an authorized Admin.</summary>
    public Task<ModerationContentResult> RestoreAsync(ContentDeletionTargetKind kind, string targetId,
        Guid expectedDeletionEventId, TrustedModerationActor actor, string reasonCode, Guid operationId,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(actor);
        return RestoreAsync(kind, targetId, expectedDeletionEventId, actor, reasonCode, operationId, null, cancellationToken);
    }

    /// <summary>Restore from a report view only if its linked report revision still matches.</summary>
    public Task<ModerationContentResult> RestoreReportedAsync(ContentDeletionTargetKind kind, string targetId,
        Guid expectedDeletionEventId, TrustedModerationActor actor, string reasonCode, Guid operationId,
        string reportId, string reportRevision, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(actor);
        ArgumentException.ThrowIfNullOrWhiteSpace(reportId);
        ArgumentException.ThrowIfNullOrWhiteSpace(reportRevision);
        return RestoreAsync(kind, targetId, expectedDeletionEventId, actor, reasonCode, operationId,
            new(reportId, reportRevision), cancellationToken);
    }

    private Task<ModerationContentResult> RestoreAsync(ContentDeletionTargetKind kind, string targetId,
        Guid expectedDeletionEventId, TrustedModerationActor actor, string reasonCode, Guid operationId,
        ReportRevision? expectedReport, CancellationToken cancellationToken)
    {
        Validate(kind, targetId, actor, reasonCode, operationId);
        RejectReservedReason(reasonCode);
        if (actor.Type != ContentDeletionActorType.Admin)
        {
            return Task.FromResult(new ModerationContentResult(ModerationContentStatus.UnauthorizedActor));
        }
        if (expectedDeletionEventId == Guid.Empty)
        {
            throw new ArgumentException("Supply the exact deletion event to restore.", nameof(expectedDeletionEventId));
        }
        return ExecuteAsync(new Operation(kind, targetId, actor, reasonCode, operationId, null, expectedDeletionEventId,
            ExpectedReport: expectedReport), cancellationToken);
    }

    private async Task<ModerationContentResult> ExecuteAsync(Operation operation, CancellationToken ct)
    {
        await using var strategyDb = await contextFactory.CreateDbContextAsync(ct);
        return await strategyDb.Database.CreateExecutionStrategy().ExecuteAsync(operation,
            (_, state, token) => TryTransitionAsync(state, token),
            (_, state, token) => VerifyCommitAsync(state, token), ct);
    }

    private async Task<ModerationContentResult> TryTransitionAsync(Operation operation, CancellationToken ct)
    {
        await using var db = await contextFactory.CreateDbContextAsync(ct);
        var verifiedKeys = operation.AiDecision is { IsNegative: false } || HasExpired(operation)
            ? [] : await VerifyObjectsAsync(db, operation, ct);
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
        var target = await LockTargetAsync(db, operation.Kind, operation.TargetId, ct);
        if (target is null)
        {
            return new(ModerationContentStatus.NotFound);
        }
        if (operation.AiDecision is not null)
        {
            var committed = await ReadAiDecisionAsync(db, operation, ct);
            if (committed is not null)
            {
                return ReplayAiDecision(operation, target, committed);
            }
            if (HasExpired(operation))
            {
                return new(ModerationContentStatus.Expired);
            }
        }
        var prior = await ReadReceiptAsync(db, operation.Id, ct);
        if (prior is not null)
        {
            if (operation.AiDecision is not null || !Matches(operation, prior))
            {
                return new(ModerationContentStatus.OperationConflict);
            }
            return await ReplayAsync(db, operation, target, prior, ct);
        }
        var blocked = await CheckPreconditionAsync(db, operation, target, ct);
        if (blocked is { } status)
        {
            return new(status);
        }
        var report = operation.ReviewedDeleteReport;
        var manualRestore = false;
        if (report is not null && !await IsPendingReportAsync(db, operation, target, report, ct))
        {
            return new(ModerationContentStatus.ReportStateConflict);
        }
        if (operation.ExpectedDeletionEventId is { } deletion)
        {
            var link = await ReadDeletionReportAsync(db, deletion, operation, target, ct);
            if (link is not null)
            {
                if ((int?)target.DeletedBy != link.ActorType || link.TargetKind != (int)operation.Kind ||
                    link.TargetId != operation.TargetId || link.Generation != target.ModerationGeneration ||
                    link.ReportId is null || link.Revision is null)
                {
                    return new(ModerationContentStatus.ReportStateConflict);
                }
                report = new(link.ReportId, link.Revision);
                manualRestore = target.DeletedBy == ContentDeletionActorType.Admin;
            }
            if (operation.ExpectedReport is { } expectedReport && report != expectedReport)
            {
                return new(ModerationContentStatus.ReportStateConflict);
            }
        }

        var requirePublicAuthor = operation.Action == ContentDeletionAction.Restore || operation.ReviewedDeleteReport is not null;
        var recipient = await ContentVisibilityLocks.LockLiveAuthorAsync(db, target.AuthorId, ct, requirePublicAuthor);
        if (recipient is null)
        {
            return new(ModerationContentStatus.AuthorUnavailable);
        }
        if ((operation.AiDecision is not null || requirePublicAuthor) &&
            operation.Kind == ContentDeletionTargetKind.Comment &&
            !await ContentVisibilityLocks.HasLiveAncestryAsync(db, operation.TargetId,
                new(target.AuthorId, target.PostId, target.JobPostingId, target.ParentCommentId), ct, requirePublicAuthor))
        {
            return new(ModerationContentStatus.AncestryUnavailable);
        }
        if (operation.AiDecision is { IsNegative: false })
        {
            await WriteAiDecisionAsync(db, operation, target, null, ct);
            if (HasExpired(operation))
            {
                return new(ModerationContentStatus.Expired);
            }
            await transaction.CommitAsync(ct);
            return new(ModerationContentStatus.Applied);
        }
        if (mediaGate is null)
        {
            return new(ModerationContentStatus.MediaUnavailable);
        }

        ModerationMediaSnapshot? media;
        try
        {
            media = await ModerationMediaSnapshot.LockAsync(db, operation.Kind, operation.TargetId, ct);
        }
        catch (Exception e) when (e.GetBaseException() is PostgresException { SqlState: PostgresErrorCodes.LockNotAvailable })
        {
            return new(ModerationContentStatus.MediaUnavailable);
        }
        if (media is null || !media.RequiredKeys.All(verifiedKeys.Contains) ||
            (operation.ExpectedDeletionEventId is { } deletingEvent &&
                !await AttachmentsMatchManifestAsync(db, deletingEvent, media.Direct, ct)))
        {
            return new(ModerationContentStatus.MediaUnavailable);
        }
        var occurredAt = DateTime.UtcNow;
        var audit = new ContentDeletionAuditEvent
        {
            Id = Guid.NewGuid(), OperationId = operation.Id, TargetId = operation.TargetId, TargetKind = operation.Kind,
            Action = operation.Action, ActorType = operation.Actor.Type, ActorId = operation.Actor.Id,
            Reason = operation.ReasonCode, OccurredAt = occurredAt,
            RestoresDeletionEventId = operation.ExpectedDeletionEventId,
            LinkedModerationReportId = operation.ReviewedDeleteReport?.ReportId,
            LinkedModerationReportRevision = operation.ReviewedDeleteReport?.Revision
        };
        if (!await mediaGate.CanTransitionAsync(db, new(operation.Kind, operation.TargetId, audit.Action,
                audit.RestoresDeletionEventId ?? audit.Id,
                Array.AsReadOnly(media.Direct), Array.AsReadOnly(media.RequiredKeys)), ct))
        {
            return new(ModerationContentStatus.MediaUnavailable);
        }

        db.ContentDeletionAuditEvents.Add(audit);
        db.ModerationTransitionIntents.Add(new ModerationTransitionIntent
        {
            AuditEventId = audit.Id, RecipientUserId = recipient, ObservedGeneration = target.ModerationGeneration
        });
        if (operation.Action == ContentDeletionAction.Delete)
        {
            db.ContentDeletionMediaManifests.Add(new ContentDeletionMediaManifest
            {
                DeletionEventId = audit.Id, Attachments = JsonSerializer.Serialize(media.Direct)
            });
        }
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException e) when (e.InnerException is PostgresException
            { SqlState: PostgresErrorCodes.UniqueViolation, ConstraintName: "IX_ContentDeletionAuditEvents_OperationId" })
        {
            // Same-target attempts serialize on the target row, except out-of-band writers.
            return new(ModerationContentStatus.OperationConflict);
        }
        catch (DbUpdateException e) when (e.InnerException is PostgresException
            { SqlState: PostgresErrorCodes.UniqueViolation, ConstraintName: "IX_ContentDeletionAuditEvents_RestoresDeletionEventId" })
        {
            return new(ModerationContentStatus.StaleDeletion);
        }
        catch (DbUpdateException e) when (e.InnerException is PostgresException
            { SqlState: PostgresErrorCodes.ForeignKeyViolation, ConstraintName: "FK_ContentDeletionAuditEvents_LinkedModerationReport" })
        {
            // A report could have been removed after review, before the first receipt links to it.
            return new(ModerationContentStatus.ReportStateConflict);
        }

        var written = (operation.Kind, operation.Action) switch
        {
            (ContentDeletionTargetKind.Post, ContentDeletionAction.Delete) => await SetDeletionAsync(db.Posts, audit, target, ct),
            (ContentDeletionTargetKind.Comment, ContentDeletionAction.Delete) => await SetDeletionAsync(db.Comments, audit, target, ct),
            (ContentDeletionTargetKind.Post, _) => await ClearDeletionAsync(db.Posts, audit, target, ct),
            _ => await ClearDeletionAsync(db.Comments, audit, target, ct)
        };
        if (written != 1)
        {
            // The row lock guards ordinary concurrent mutations. Do not retain orphan records if a guard fails.
            throw new DbUpdateConcurrencyException("Locked moderation content no longer matched the transition.");
        }
        if (report is not null && !await UpdateLinkedReportAsync(db, operation, target, report, manualRestore, occurredAt, ct))
        {
            return new(ModerationContentStatus.ReportStateConflict);
        }
        if (operation is { Kind: ContentDeletionTargetKind.Post, Action: ContentDeletionAction.Restore })
        {
            // The authorized restore is independent approval of this exact generation. Do not retry a rejected
            // decision or rewrite any saved enrichment. Unprocessed posts still go through normal moderation.
            await QueueMissingPostEnrichmentAsync(db, operation.TargetId, target.ModerationGeneration + 1, audit.Id, ct);
            await db.SaveChangesAsync(ct);
        }
        if (operation.AiDecision is not null)
        {
            await WriteAiDecisionAsync(db, operation, target, audit.Id, ct);
            if (HasExpired(operation))
            {
                return new(ModerationContentStatus.Expired);
            }
        }
        await transaction.CommitAsync(ct);
        return new(ModerationContentStatus.Applied, audit.Id);
    }

    private async Task<HashSet<string>> VerifyObjectsAsync(ExpertBridgeDbContext db, Operation operation,
        CancellationToken ct)
    {
        if (mediaGate is null || objectVerifier is null || await ReadReceiptAsync(db, operation.Id, ct) is not null)
        {
            return [];
        }

        // Avoid probing arbitrary stale or non-restorable targets. Repeat authoritative checks under locks later.
        var candidates = operation.Kind == ContentDeletionTargetKind.Post
            ? db.Posts.IgnoreQueryFilters().Where(p => p.Id == operation.TargetId).Select(p => new
                { p.IsDeleted, p.DeletedBy, p.CurrentDeletionEventId, p.ModerationGeneration })
            : db.Comments.IgnoreQueryFilters().Where(c => c.Id == operation.TargetId).Select(c => new
                { c.IsDeleted, c.DeletedBy, c.CurrentDeletionEventId, c.ModerationGeneration });
        var current = await candidates.SingleOrDefaultAsync(ct);
        if (current is null || (operation.ExpectedDeletionEventId is { } deletion
            ? !current.IsDeleted || current.CurrentDeletionEventId != deletion ||
                current.DeletedBy is not (ContentDeletionActorType.Ai or ContentDeletionActorType.Admin)
            : current.IsDeleted || current.ModerationGeneration != operation.ExpectedGeneration))
        {
            return [];
        }

        var keys = await ModerationMediaSnapshot.ReadKeysAsync(db, operation.Kind, operation.TargetId, ct);
        if (keys.Length == 0 || keys.Any(string.IsNullOrWhiteSpace))
        {
            return [];
        }
        if (db.Database.CurrentTransaction is not null || System.Transactions.Transaction.Current is not null)
        {
            throw new InvalidOperationException("Object verification cannot run inside a transaction.");
        }
        return await objectVerifier.AllExistAsync(Array.AsReadOnly(keys), ct)
            ? keys.ToHashSet(StringComparer.Ordinal) : [];
    }

    private async Task<ExecutionResult<ModerationContentResult>> VerifyCommitAsync(Operation operation, CancellationToken ct)
    {
        await using var db = await contextFactory.CreateDbContextAsync(ct);
        if (operation.AiDecision is { } decision)
        {
            var committed = await ReadAiDecisionAsync(db, operation, ct);
            return committed is not null && (committed.DeletionEventId is not null) == decision.IsNegative
                ? new(true, new(ModerationContentStatus.Applied, committed.DeletionEventId))
                : new(false, default);
        }
        var receipt = await ReadReceiptAsync(db, operation.Id, ct);
        // Unlike a caller replay, this answers whether the atomic commit happened even if now superseded.
        return receipt is not null && Matches(operation, receipt)
            ? new ExecutionResult<ModerationContentResult>(true, new(ModerationContentStatus.Applied, receipt.Audit.Id))
            : new ExecutionResult<ModerationContentResult>(false, default);
    }

    private static Task<Receipt?> ReadReceiptAsync(ExpertBridgeDbContext db, Guid id, CancellationToken ct) =>
        (from audit in db.ContentDeletionAuditEvents.AsNoTracking()
            where audit.OperationId == id
            join intent in db.ModerationTransitionIntents on audit.Id equals intent.AuditEventId into intents
            from intent in intents.DefaultIfEmpty()
            select new Receipt(audit, (long?)intent.ObservedGeneration)).SingleOrDefaultAsync(ct);

    private static bool Matches(Operation operation, Receipt prior) => prior.Audit.TargetKind == operation.Kind &&
        prior.Audit.TargetId == operation.TargetId && prior.Audit.Action == operation.Action &&
        prior.Audit.ActorType == operation.Actor.Type && prior.Audit.ActorId == operation.Actor.Id &&
        prior.Audit.Reason == operation.ReasonCode && prior.Audit.RestoresDeletionEventId == operation.ExpectedDeletionEventId &&
        prior.Audit.LinkedModerationReportId == operation.ReviewedDeleteReport?.ReportId &&
        prior.Audit.LinkedModerationReportRevision == operation.ReviewedDeleteReport?.Revision &&
        prior.ObservedGeneration is not null &&
        (operation.ExpectedGeneration is null || prior.ObservedGeneration == operation.ExpectedGeneration);

    private static async Task<ModerationContentResult> ReplayAsync(ExpertBridgeDbContext db, Operation operation,
        TargetState target, Receipt prior, CancellationToken ct)
    {
        if (operation.Action == ContentDeletionAction.Delete)
        {
            return target.IsDeleted && target.CurrentDeletionEventId == prior.Audit.Id &&
                target.ModerationGeneration == operation.ExpectedGeneration
                ? new(ModerationContentStatus.Replayed, prior.Audit.Id)
                : new(ModerationContentStatus.StaleGeneration);
        }

        // A normal edit of the active row is not a newer deletion cycle. Use durable generation order, not clocks.
        var newer = !target.IsDeleted && await (from audit in db.ContentDeletionAuditEvents
            join intent in db.ModerationTransitionIntents on audit.Id equals intent.AuditEventId
            where audit.TargetKind == operation.Kind && audit.TargetId == operation.TargetId &&
                intent.ObservedGeneration > prior.ObservedGeneration
            select audit.Id).AnyAsync(ct);
        return !target.IsDeleted && !newer
            ? new(ModerationContentStatus.Replayed, prior.Audit.Id)
            : new(ModerationContentStatus.StaleDeletion);
    }

    private static async Task<ModerationContentStatus?> CheckPreconditionAsync(ExpertBridgeDbContext db,
        Operation operation, TargetState target, CancellationToken ct)
    {
        if (operation.Action == ContentDeletionAction.Delete)
        {
            if (target.ModerationGeneration != operation.ExpectedGeneration)
            {
                return ModerationContentStatus.StaleGeneration;
            }
            return target.IsDeleted ? ModerationContentStatus.AlreadyDeleted : null;
        }
        if (!target.IsDeleted)
        {
            return ModerationContentStatus.StaleDeletion;
        }
        if (target.DeletedBy is not (ContentDeletionActorType.Ai or ContentDeletionActorType.Admin))
        {
            return ModerationContentStatus.NotRestorable;
        }
        if (target.CurrentDeletionEventId != operation.ExpectedDeletionEventId ||
            await db.ContentDeletionAuditEvents.AnyAsync(e => e.RestoresDeletionEventId == target.CurrentDeletionEventId, ct))
        {
            return ModerationContentStatus.StaleDeletion;
        }
        var deletedGeneration = await db.Database.SqlQuery<long?>($"""
            SELECT "ObservedGeneration" AS "Value" FROM "ModerationTransitionIntents"
            WHERE "AuditEventId" = {operation.ExpectedDeletionEventId} FOR SHARE
            """).SingleOrDefaultAsync(ct);
        // A hide that has no command receipt, or whose reviewed input changed while hidden, cannot be republished.
        if (deletedGeneration is null)
        {
            return ModerationContentStatus.NotRestorable;
        }
        return deletedGeneration != target.ModerationGeneration ? ModerationContentStatus.StaleDeletion : null;
    }

    private static Task<TargetState?> LockTargetAsync(ExpertBridgeDbContext db, ContentDeletionTargetKind kind,
        string id, CancellationToken ct) => (kind == ContentDeletionTargetKind.Post
        ? db.Database.SqlQuery<TargetState>($"""
            SELECT "AuthorId", "IsDeleted", "DeletedBy", "CurrentDeletionEventId", "ModerationGeneration",
                NULL::text AS "PostId", NULL::text AS "JobPostingId", NULL::text AS "ParentCommentId"
            FROM "Posts" WHERE "Id" = {id} FOR UPDATE
            """)
        : db.Database.SqlQuery<TargetState>($"""
            SELECT "AuthorId", "IsDeleted", "DeletedBy", "CurrentDeletionEventId", "ModerationGeneration",
                "PostId", "JobPostingId", "ParentCommentId"
            FROM "Comments" WHERE "Id" = {id} FOR UPDATE
            """)).SingleOrDefaultAsync(ct);

    private static Task<int> SetDeletionAsync<T>(DbSet<T> targets, ContentDeletionAuditEvent audit, TargetState target,
        CancellationToken ct) where T : BaseModel, IContentWithDeletionAudit => targets.IgnoreQueryFilters()
        .Where(c => c.Id == audit.TargetId && c.ModerationGeneration == target.ModerationGeneration && !c.IsDeleted &&
            c.CurrentDeletionEventId == null)
        .ExecuteUpdateAsync(s => s.SetProperty(c => c.IsDeleted, true)
            .SetProperty(c => c.DeletedAt, audit.OccurredAt)
            .SetProperty(c => c.DeletedBy, audit.ActorType)
            .SetProperty(c => c.DeletedByActorId, audit.ActorId)
            .SetProperty(c => c.DeletionReason, audit.Reason)
            .SetProperty(c => c.CurrentDeletionEventId, audit.Id), ct);

    private static Task<int> ClearDeletionAsync<T>(DbSet<T> targets, ContentDeletionAuditEvent audit, TargetState target,
        CancellationToken ct) where T : BaseModel, IContentWithDeletionAudit => targets.IgnoreQueryFilters()
        .Where(c => c.Id == audit.TargetId && c.ModerationGeneration == target.ModerationGeneration && c.IsDeleted &&
            c.CurrentDeletionEventId == audit.RestoresDeletionEventId && c.DeletedBy == target.DeletedBy)
        .ExecuteUpdateAsync(s => s.SetProperty(c => c.IsDeleted, false)
            .SetProperty(c => c.DeletedAt, (DateTime?)null)
            .SetProperty(c => c.DeletedBy, (ContentDeletionActorType?)null)
            .SetProperty(c => c.DeletedByActorId, (string?)null)
            .SetProperty(c => c.DeletionReason, (string?)null)
            .SetProperty(c => c.CurrentDeletionEventId, (Guid?)null), ct);

    private static async Task<bool> AttachmentsMatchManifestAsync(ExpertBridgeDbContext db, Guid deletion,
        ModerationAttachment[] attachments, CancellationToken ct)
    {
        var attachmentsJson = await db.Database.SqlQuery<string>($"""
            SELECT "Attachments" AS "Value" FROM "ContentDeletionMediaManifests"
            WHERE "DeletionEventId" = {deletion} FOR SHARE
            """).SingleOrDefaultAsync(ct);
        if (attachmentsJson is null)
        {
            return false;
        }
        try
        {
            var expected = JsonSerializer.Deserialize<ModerationAttachment[]>(attachmentsJson);
            return expected is not null && expected.SequenceEqual(attachments);
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static void Validate(ContentDeletionTargetKind kind, string targetId, TrustedModerationActor actor,
        string reasonCode, Guid operationId)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(targetId);
        ArgumentNullException.ThrowIfNull(actor);
        ArgumentException.ThrowIfNullOrWhiteSpace(reasonCode);
        if (reasonCode.Length > 64 || reasonCode.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('.' or '-' or '_')))
        {
            throw new ArgumentException("Supply a bounded moderation reason code, not free text.", nameof(reasonCode));
        }
        if (kind is not (ContentDeletionTargetKind.Post or ContentDeletionTargetKind.Comment))
        {
            throw new ArgumentOutOfRangeException(nameof(kind));
        }
        if (operationId == Guid.Empty)
        {
            throw new ArgumentException("An operation ID is required.", nameof(operationId));
        }
    }

    private static void RejectReservedReason(string reasonCode)
    {
        if (reasonCode == ContentDeletionAuditEvent.ManualReportDeletionReasonCode)
        {
            throw new ArgumentException("The reason is reserved for Admin deletion of a reviewed report.", nameof(reasonCode));
        }
    }

    private sealed record Operation(ContentDeletionTargetKind Kind, string TargetId, TrustedModerationActor Actor,
        string ReasonCode, Guid Id, long? ExpectedGeneration, Guid? ExpectedDeletionEventId, AiDecision? AiDecision = null,
        ReportRevision? ExpectedReport = null)
    {
        public ContentDeletionAction Action => ExpectedDeletionEventId is null ? ContentDeletionAction.Delete : ContentDeletionAction.Restore;
        public ReportRevision? ReviewedDeleteReport => Action == ContentDeletionAction.Delete ? ExpectedReport : null;
    }

    private sealed record TargetState(string AuthorId, bool IsDeleted, ContentDeletionActorType? DeletedBy,
        Guid? CurrentDeletionEventId, long ModerationGeneration, string? PostId, string? JobPostingId,
        string? ParentCommentId);


    private sealed record Receipt(ContentDeletionAuditEvent Audit, long? ObservedGeneration);
}
