using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities.ContentDeletion;
using Microsoft.EntityFrameworkCore;
using Pgvector;

namespace ExpertBridge.Tests.Integration;

public sealed partial class ModerationContentTransitionTests
{
    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false, 2)]
    [InlineData(ContentDeletionTargetKind.Post, true, 0)]
    [InlineData(ContentDeletionTargetKind.Comment, false, 0)]
    public async Task OnlyCommittedCleanPostDecisionsQueueRevisionBoundEnrichment(
        ContentDeletionTargetKind kind, bool negative, int expectedWork)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var command = Command();
        var expires = DateTimeOffset.UtcNow.AddMinutes(2);
        (await command.ApplyAiDecisionAsync(kind, seed.Id, generation, expires, Ai, negative, new())).Status
            .ShouldBe(ModerationContentStatus.Applied);
        (await command.ApplyAiDecisionAsync(kind, seed.Id, generation, expires, Ai, negative, new())).Status
            .ShouldBe(ModerationContentStatus.Replayed);

        await using var verify = database.CreateContext();
        var work = await verify.PostEnrichmentWork.Where(w => w.PostId == seed.Id).OrderBy(w => w.Kind).ToArrayAsync();
        work.Length.ShouldBe(expectedWork);
        work.ShouldAllBe(w => w.Generation == generation && w.RestoreEventId == null && w.CompletedAt == null);
        if (expectedWork == 2)
        {
            work.Select(w => w.Kind).ShouldBe([PostEnrichmentKind.Tags, PostEnrichmentKind.Embedding]);
        }
    }

    [Fact]
    public async Task RestoreQueuesOnlyMissingEnrichmentForItsOwnGenerationWithoutRetryingTheRejection()
    {
        const ContentDeletionTargetKind kind = ContentDeletionTargetKind.Post;
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var command = Command();
        var rejection = await command.ApplyAiDecisionAsync(kind, seed.Id, generation, DateTimeOffset.UtcNow.AddMinutes(2),
            Ai, true, new());
        rejection.Status.ShouldBe(ModerationContentStatus.Applied);
        var existingEmbedding = new Vector(Enumerable.Repeat(0.125f, 1024).ToArray());
        await using (var setup = database.CreateContext())
        {
            (await setup.Posts.IgnoreQueryFilters().Where(p => p.Id == seed.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(p => p.Embedding, existingEmbedding))).ShouldBe(1);
        }

        var operation = Guid.NewGuid();
        var restored = await command.RestoreAsync(kind, seed.Id, rejection.EventId!.Value, Admin, "reviewed", operation);
        restored.Status.ShouldBe(ModerationContentStatus.Applied);
        (await command.RestoreAsync(kind, seed.Id, rejection.EventId.Value, Admin, "reviewed", operation))
            .Status.ShouldBe(ModerationContentStatus.Replayed);

        await using var verify = database.CreateContext();
        var work = await verify.PostEnrichmentWork.Where(w => w.PostId == seed.Id).ToArrayAsync();
        work.Length.ShouldBe(1);
        work[0].Kind.ShouldBe(PostEnrichmentKind.Tags);
        work[0].RestoreEventId.ShouldBe(restored.EventId);
        work[0].Generation.ShouldBe(generation + 1);
        var post = await verify.Posts.SingleAsync(p => p.Id == seed.Id);
        post.Embedding.ShouldBe(existingEmbedding);
        post.IsProcessed.ShouldBeTrue();
        post.IsSafeContent.ShouldBeFalse();
        (await verify.AiModerationDecisions.CountAsync(d => d.TargetId == seed.Id)).ShouldBe(1);
    }
}
