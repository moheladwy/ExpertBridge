using System.Text.RegularExpressions;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Pgvector.EntityFrameworkCore;

namespace ExpertBridge.Tests.Integration;

public sealed class JobAcceptanceMigrationTests
{
    [Fact]
    public void FreshUpgradeScript_UsesConcurrentIndexesAndSeparatesBackfillAndConstraintValidation()
    {
        using var db = CreateContext();
        var migrations = db.Database.GetMigrations().ToList();
        var target = migrations.IndexOf("20261206100000_AddJobAcceptanceLinks");
        target.ShouldBeGreaterThan(0);

        var script = db.GetService<IMigrator>().GenerateScript(migrations[target - 1], migrations[target]);
        var snapshot = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Snapshots", "AddJobAcceptanceLinks.generated.sql"));

        script.ShouldNotContain("DROP INDEX CONCURRENTLY", customMessage: "A retry must leave valid indexes and their uniqueness guarantees in place.");
        script.ReplaceLineEndings("\n").TrimEnd().ShouldBe(snapshot.ReplaceLineEndings("\n").TrimEnd());
        var ddl = Regex.Replace(script, @"\s+", " ");

        script.ShouldContain("UPDATE \"Jobs\"");
        script.ShouldContain("CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS \"IX_JobApplications_JobId\"");
        script.ShouldContain("CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS \"IX_JobOffers_JobId\"");
        ddl.ShouldContain("ADD CONSTRAINT \"FK_JobApplications_Jobs_JobId\" FOREIGN KEY (\"JobId\") REFERENCES \"Jobs\" (\"Id\") ON DELETE RESTRICT NOT VALID");
        ddl.ShouldContain("ADD CONSTRAINT \"FK_JobOffers_Jobs_JobId\" FOREIGN KEY (\"JobId\") REFERENCES \"Jobs\" (\"Id\") ON DELETE RESTRICT NOT VALID");
        script.ShouldContain("VALIDATE CONSTRAINT \"FK_JobApplications_Jobs_JobId\"");
        script.ShouldContain("VALIDATE CONSTRAINT \"FK_JobOffers_Jobs_JobId\"");

        Regex.IsMatch(script, @"(?im)^\s*(BEGIN|START TRANSACTION|COMMIT)\s*;")
            .ShouldBeFalse("Expected all migration operations to run as short autocommit commands.");
    }

    [Fact]
    public void UpgradeStartingAfterMigration_DoesNotReplayIt()
    {
        using var db = CreateContext();
        var migrations = db.Database.GetMigrations().ToList();
        migrations.ShouldContain("20261206100000_AddJobAcceptanceLinks");

        var script = db.GetService<IMigrator>().GenerateScript(
            "20261206100000_AddJobAcceptanceLinks",
            migrations[^1]);

        script.ShouldNotContain("CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS \"IX_JobApplications_JobId\"");
    }

    private static ExpertBridgeDbContext CreateContext()
    {
        var options = new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql("Host=localhost;Database=unused;Username=unused;Password=unused", provider => provider.UseVector())
            .Options;
        return new ExpertBridgeDbContext(options);
    }
}
