using System.Security.Claims;
using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Admin.Services;

internal sealed class AdminDeletedContent(AdminModerationAccess access, AdminRestoreReadiness readiness,
    IDbContextFactory<ExpertBridgeDbContext> factory)
{
    internal const int MaximumLimit = 100;
    internal const int MaximumOffset = 10_000;

    internal static bool IsValidId(string id) => id.Length is > 0 and <= 256 && !string.IsNullOrWhiteSpace(id) &&
        !id.Any(char.IsControl);

    internal async Task<DeletedContentPage?> ReadPageAsync(ClaimsPrincipal caller, ContentDeletionTargetKind? kind,
        ContentDeletionActorType? actor, bool filterByActor, int limit, int offset, CancellationToken ct = default)
    {
        ValidatePaging(limit, offset);
        if (await access.GetAuthorizedIdAsync(caller, ct) is null) return null;

        await using var db = await factory.CreateDbContextAsync(ct);
        var query = Targets(db, kind).Where(row => row.IsDeleted);
        if (filterByActor) query = query.Where(row => row.Actor == actor);
        var rows = await query.OrderByDescending(row => row.DeletedAt.HasValue).ThenByDescending(row => row.DeletedAt)
            .ThenBy(row => row.Id).ThenBy(row => row.Kind).Skip(offset).Take(limit + 1).ToListAsync(ct);
        var enabled = readiness.IsEnabled;
        return new(rows.Take(limit).Select(row => Map(row, enabled)).ToArray(), NextOffset(rows.Count, offset, limit));
    }

    internal async Task<DeletedContentHistory?> ReadHistoryAsync(ClaimsPrincipal caller, ContentDeletionTargetKind kind,
        string id, int limit, int offset, CancellationToken ct = default)
    {
        ValidatePaging(limit, offset);
        if (!IsValidId(id)) throw new ArgumentException("A bounded target ID is required.", nameof(id));
        if (await access.GetAuthorizedIdAsync(caller, ct) is null) return null;

        await using var db = await factory.CreateDbContextAsync(ct);
        var target = await Targets(db, kind).SingleOrDefaultAsync(row => row.Id == id, ct);
        var history = db.ContentDeletionAuditEvents.AsNoTracking().Where(e => e.TargetKind == kind && e.TargetId == id);
        var events = await history.OrderByDescending(e => e.OccurredAt.HasValue).ThenByDescending(e => e.OccurredAt)
            .ThenByDescending(e => e.Id).Skip(offset).Take(limit + 1)
            .Select(e => new EventRow(e.Id, e.Action, e.ActorType, e.ActorId, e.Reason, e.OccurredAt, e.RestoresDeletionEventId))
            .ToListAsync(ct);
        var exists = target is not null || events.Count > 0 || (offset > 0 && await history.AnyAsync(ct));
        return new(exists, target is null ? null : Map(target, readiness.IsEnabled), events.Take(limit).Select(e =>
            new DeletedContentEvent(e.Id, e.Action switch
            {
                ContentDeletionAction.Delete => "delete",
                ContentDeletionAction.Restore => "restore",
                _ => "legacy_snapshot"
            }, ActorLabel(e.Actor), e.ActorId, e.Reason, e.OccurredAt, e.RestoresDeletionEventId)).ToArray(),
            NextOffset(events.Count, offset, limit));
    }

    private static IQueryable<Row> Targets(ExpertBridgeDbContext db, ContentDeletionTargetKind? kind) => kind switch
    {
        ContentDeletionTargetKind.Post => Project(db, db.Posts, ContentDeletionTargetKind.Post),
        ContentDeletionTargetKind.Comment => Project(db, db.Comments, ContentDeletionTargetKind.Comment),
        null => Project(db, db.Posts, ContentDeletionTargetKind.Post)
            .Concat(Project(db, db.Comments, ContentDeletionTargetKind.Comment)),
        _ => throw new ArgumentOutOfRangeException(nameof(kind))
    };

    private static IQueryable<Row> Project<T>(ExpertBridgeDbContext db, DbSet<T> targets, ContentDeletionTargetKind kind)
        where T : BaseModel, IContentWithDeletionAudit => targets.IgnoreQueryFilters().AsNoTracking()
        .Select(row => new Row
        {
            Id = row.Id, Kind = kind, IsDeleted = row.IsDeleted, DeletedAt = row.DeletedAt, Actor = row.DeletedBy,
            ActorId = row.DeletedByActorId, Reason = row.DeletionReason, EventId = row.CurrentDeletionEventId,
            HasCurrentReceipt = db.ModerationTransitionIntents.Any(intent => intent.AuditEventId == row.CurrentDeletionEventId &&
                intent.ObservedGeneration == row.ModerationGeneration) &&
                db.ContentDeletionMediaManifests.Any(manifest => manifest.DeletionEventId == row.CurrentDeletionEventId)
        });

    private static DeletedContentItem Map(Row row, bool enabled) => new(row.Id,
        row.Kind == ContentDeletionTargetKind.Post ? "post" : "comment", row.IsDeleted, row.DeletedAt,
        row.IsDeleted ? ActorLabel(row.Actor) : null, row.ActorId, row.Reason, row.EventId,
        !row.IsDeleted ? "not_deleted" : row.Actor switch
        {
            null => "legacy_deletion",
            ContentDeletionActorType.User => "owner_deletion",
            _ when !row.HasCurrentReceipt => "deletion_unverified",
            _ when !enabled => "restore_disabled",
            // The command checks author, ancestry and actual media under the required locks. Never imply success here.
            _ => "requires_validation"
        });

    private static string ActorLabel(ContentDeletionActorType? actor) => actor switch
    {
        ContentDeletionActorType.Ai => "ai",
        ContentDeletionActorType.Admin => "admin",
        ContentDeletionActorType.User => "user",
        _ => "unknown"
    };

    private static int? NextOffset(int actual, int offset, int limit) => actual > limit && offset + limit <= MaximumOffset
        ? offset + limit : null;

    private static void ValidatePaging(int limit, int offset)
    {
        if (limit is < 1 or > MaximumLimit) throw new ArgumentOutOfRangeException(nameof(limit));
        if (offset is < 0 or > MaximumOffset) throw new ArgumentOutOfRangeException(nameof(offset));
    }

    private sealed class Row
    {
        public required string Id { get; init; }
        public ContentDeletionTargetKind Kind { get; init; }
        public bool IsDeleted { get; init; }
        public DateTime? DeletedAt { get; init; }
        public ContentDeletionActorType? Actor { get; init; }
        public string? ActorId { get; init; }
        public string? Reason { get; init; }
        public Guid? EventId { get; init; }
        public bool HasCurrentReceipt { get; init; }
    }

    private sealed record EventRow(Guid Id, ContentDeletionAction Action, ContentDeletionActorType? Actor,
        string? ActorId, string? Reason, DateTime? OccurredAt, Guid? RestoresDeletionEventId);
}

internal sealed record DeletedContentItem(string Id, string Kind, bool IsDeleted, DateTime? DeletedAt, string? Actor,
    string? ActorId, string? Reason, Guid? CurrentDeletionEventId, string RestoreStatus);
internal sealed record DeletedContentPage(IReadOnlyList<DeletedContentItem> Items, int? NextOffset);
internal sealed record DeletedContentEvent(Guid Id, string Action, string Actor, string? ActorId, string? Reason,
    DateTime? OccurredAt, Guid? RestoresDeletionEventId);
internal sealed record DeletedContentHistory([property: System.Text.Json.Serialization.JsonIgnore] bool Exists,
    DeletedContentItem? Target, IReadOnlyList<DeletedContentEvent> Events, int? NextOffset);
