using System.Data.Common;
using System.Net.Http.Json;
using System.Text.Json;
using ExpertBridge.Core.Entities.Chats;
using ExpertBridge.Core.Entities.JobApplications;
using ExpertBridge.Core.Entities.Jobs;
using ExpertBridge.Core.Entities.JobStatuses;
using ExpertBridge.Core.Entities.Profiles;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore.Diagnostics;
using static ExpertBridge.Tests.Integration.JobApplicationRejectionTests;

namespace ExpertBridge.Tests.Integration;

/// <summary>
///     Applicants on <c>GET /api/jobPostings/{id}/applications</c> carry their real completed-job count (#478), from a
///     query whose count doesn't grow with the number of applicants.
/// </summary>
[Collection(PostgresTestGroup.Name)]
public sealed class ApplicantJobsDoneTests(PostgresFixture database)
{
    [Fact]
    public async Task JobsDone_CountsOnlyCompletedVisibleJobsWhereTheApplicantWorked()
    {
        var row = await SeedAsync(database);
        Profile veteran;
        await using (var db = database.CreateContext())
        {
            veteran = CreateProfile("Veteran");
            db.Add(new JobApplication
            {
                JobPostingId = row.Posting.Id, Applicant = veteran, ApplicantId = veteran.Id, OfferedCost = 500m
            });
            var hirer = CreateProfile("OtherHirer");
            db.Add(hirer);
            foreach (var status in new[] { JobStatusEnum.Completed, JobStatusEnum.Completed, JobStatusEnum.Completed })
                db.Add(NewJob(hirer, veteran, status));
            db.Add(NewJob(hirer, veteran, JobStatusEnum.Completed, deleted: true));
            db.Add(NewJob(veteran, hirer, JobStatusEnum.Completed)); // veteran hired someone: not their work
            foreach (var status in new[] { JobStatusEnum.InProgress, JobStatusEnum.Cancelled, JobStatusEnum.Declined })
                db.Add(NewJob(hirer, row.Worker, status));
            await db.SaveChangesAsync();
        }

        await using var api = await JobLifecycleApi.StartAsync(database);
        using var owner = Client(api.GetTestClient(), row.Owner);
        var list = await owner.GetFromJsonAsync<JsonElement>($"/api/jobpostings/{row.Posting.Id}/applications");

        JobsDone(list, row.Worker.Id).ShouldBe(0);
        JobsDone(list, veteran.Id).ShouldBe(3);
    }

    [Fact]
    public async Task ListQueries_DoNotGrowWithTheNumberOfApplicants()
    {
        var counter = new CommandCounter();
        var one = await SeedAsync(database);
        var many = await SeedAsync(database);
        await using (var db = database.CreateContext())
        {
            for (var i = 0; i < 4; i++)
            {
                var applicant = CreateProfile($"Applicant{i}");
                db.Add(new JobApplication
                {
                    JobPostingId = many.Posting.Id, Applicant = applicant, ApplicantId = applicant.Id, OfferedCost = 1m
                });
            }

            await db.SaveChangesAsync();
        }

        await using var api = await JobLifecycleApi.StartAsync(database, counter);
        using var owner = Client(api.GetTestClient(), one.Owner);
        using var manyOwner = Client(api.GetTestClient(), many.Owner);
        (await owner.GetFromJsonAsync<JsonElement>($"/api/jobpostings/{one.Posting.Id}/applications"))
            .GetArrayLength().ShouldBe(1);
        var forOne = counter.Reset();
        (await manyOwner.GetFromJsonAsync<JsonElement>($"/api/jobpostings/{many.Posting.Id}/applications"))
            .GetArrayLength().ShouldBe(5);

        counter.Reset().ShouldBe(forOne);
    }

    private static int JobsDone(JsonElement list, string applicantId) => list.EnumerateArray()
        .Single(a => a.GetProperty("applicantId").GetString() == applicantId)
        .GetProperty("applicant").GetProperty("jobsDone").GetInt32();

    private static Job NewJob(Profile author, Profile worker, JobStatusEnum status, bool deleted = false) => new()
    {
        Title = "Done", Description = "D", Area = "Remote", ActualCost = 1m, AuthorId = author.Id, WorkerId = worker.Id,
        Status = status, IsCompleted = status == JobStatusEnum.Completed, StartedAt = DateTime.UtcNow,
        Chat = new Chat { HirerId = author.Id, WorkerId = worker.Id }, IsDeleted = deleted
    };

    private sealed class CommandCounter : DbCommandInterceptor
    {
        private int _count;

        public int Reset() => Interlocked.Exchange(ref _count, 0);

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            Interlocked.Increment(ref _count);
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }
}
