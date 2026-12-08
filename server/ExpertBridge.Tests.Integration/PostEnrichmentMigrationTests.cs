using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.ModerationReports;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Testcontainers.PostgreSql;

namespace ExpertBridge.Tests.Integration;

public sealed class PostEnrichmentMigrationTests
{
    [Fact]
    public async Task UpgradeQueuesOnlyCurrentCleanReceiptsAndDoesNotRepeatExistingEffects()
    {
        await using var container = new PostgreSqlBuilder("pgvector/pgvector:pg18").Build();
        await container.StartAsync();
        var options = new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(container.GetConnectionString(), o => o.UseVector()).Options;
        await using var prior = new ExpertBridgeDbContext(options);
        var migrator = prior.GetService<IMigrator>();
        await migrator.MigrateAsync("20261207180000_AddPublicCommentAncestry");
        var user = new User
        {
            Email = "migration@example.test", Username = "migration", ProviderId = "migration", FirstName = "Test", LastName = "Author"
        };
        var author = new Profile
        {
            User = user, Email = user.Email, Username = user.Username, FirstName = user.FirstName, LastName = user.LastName
        };
        Post Post(bool tagged = false) => new()
        {
            Title = "title", Content = "body", Author = author, AuthorId = author.Id,
            IsProcessed = true, IsSafeContent = true, IsTagged = tagged
        };
        var tagged = Post(tagged: true);
        var edited = Post();
        var legacy = Post();
        var current = Post();
        prior.AddRange(tagged, edited, legacy, current);
        await prior.SaveChangesAsync();
        foreach (var post in new[] { current, tagged, edited })
        {
            var report = new ModerationReport
            {
                ContentId = post.Id, ContentType = ContentTypes.Post, ReportedBy = ReportedBy.Ai,
                AuthorId = author.Id, Reason = "No issues."
            };
            prior.ModerationReports.Add(report);
            prior.AiModerationDecisions.Add(new AiModerationDecisionRecord
            {
                TargetKind = ContentDeletionTargetKind.Post, TargetId = post.Id, Generation = post.ModerationGeneration,
                ReportId = report.Id, CleanFollowUpPending = true
            });
        }
        await prior.SaveChangesAsync();
        (await prior.Posts.Where(p => p.Id == edited.Id).ExecuteUpdateAsync(set => set.SetProperty(p => p.Content, "new input")))
            .ShouldBe(1);

        await migrator.MigrateAsync();
        await using var upgraded = new ExpertBridgeDbContext(options);
        upgraded.Database.HasPendingModelChanges().ShouldBeFalse();
        var work = await upgraded.PostEnrichmentWork.ToArrayAsync();
        work.Length.ShouldBe(3);
        work.Where(w => w.PostId == current.Id).OrderBy(w => w.Kind).Select(w => w.Kind)
            .ShouldBe([PostEnrichmentKind.Tags, PostEnrichmentKind.Embedding]);
        work.Where(w => w.PostId == tagged.Id).Select(w => w.Kind).ShouldBe([PostEnrichmentKind.Embedding]);
        work.ShouldAllBe(w => w.Generation == current.ModerationGeneration && w.AvailableAt != null &&
            w.CompletedAt == null && w.RestoreEventId == null);
    }
}
