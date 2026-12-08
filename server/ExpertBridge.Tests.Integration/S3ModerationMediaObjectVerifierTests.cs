using System.Net;
using ExpertBridge.Application.Services;
using ExpertBridge.Worker.Services;
using Microsoft.Extensions.DependencyInjection;
using OpenTelemetry;

namespace ExpertBridge.Tests.Integration;

public sealed class S3ModerationMediaObjectVerifierTests
{
    [Theory]
    [InlineData("ModerationMediaVerification:Enabled", null)]
    [InlineData("ModerationMediaVerification:Enabled", "false")]
    [InlineData("ModerationMediaVerification:ExpectedBucketOwner", null)]
    [InlineData("ModerationMediaVerification:ExpectedBucketOwner", "123")]
    [InlineData("AwsS3:BucketName", null)]
    [InlineData("AwsS3:BucketName", "access-point-123-s3alias")]
    [InlineData("AwsS3:BucketName", "https://different.example.test")]
    [InlineData("AwsS3:Region", null)]
    public void WorkerStaysDisabledWithoutExplicitAndValidVerifierConfiguration(string entry, string? value)
    {
        using var configuration = FakeModerationS3.Configuration();
        configuration[entry] = value;
        configuration["AuditedAiModeration:Enabled"] = "true";
        configuration["AuditedAiModeration:ContentSchemaVerified"] = "true";
        configuration["AuditedAiModeration:PrivateImmutableMediaVerified"] = "true";
        configuration["AuditedAiModeration:LegacyWorkersQuiesced"] = "true";
        configuration["AuditedAiModeration:SystemActorId"] = "test-ai";
        var s3 = new FakeModerationS3();
        var services = new ServiceCollection().AddSingleton(TimeProvider.System).AddAuditedAiModeration(configuration);
        s3.Register(services);
        using var provider = services.BuildServiceProvider();
        using var scope = provider.CreateScope();

        Assert.Null(scope.ServiceProvider.GetService<IModerationMediaObjectVerifier>());
        Assert.Null(scope.ServiceProvider.GetRequiredService<AuditedAiModerationReadiness>().Actor);
        Assert.Equal(0, s3.ClientsBuilt);
    }

    [Theory]
    [InlineData(HttpStatusCode.NotFound, false, false)]
    [InlineData(HttpStatusCode.Forbidden, false, false)]
    [InlineData(HttpStatusCode.ServiceUnavailable, false, false)]
    [InlineData(HttpStatusCode.OK, false, false)]
    [InlineData(HttpStatusCode.OK, true, true)]
    [InlineData(HttpStatusCode.PartialContent, true, false)]
    public async Task EveryKeyRequiresUnambiguousHeadEvidence(HttpStatusCode status, bool etag, bool marker)
    {
        var s3 = new FakeModerationS3();
        s3.Respond = _ => Task.FromResult(s3.Requests.Count == 1
            ? FakeModerationS3.Response(HttpStatusCode.OK, etag: true)
            : FakeModerationS3.Response(status, etag, marker));
        using var services = CreateServices(s3);
        var verifier = services.GetRequiredService<IModerationMediaObjectVerifier>();

        Assert.False(await verifier.AllExistAsync(["Keep/Exact", "keep/exact", "not-necessary"], CancellationToken.None));
        Assert.Collection(s3.Requests, first => Assert.Equal("/Keep/Exact", first.PathAndQuery),
            second => Assert.Equal("/keep/exact", second.PathAndQuery));
    }

    [Theory]
    [InlineData("  ")]
    [InlineData("uploads/../private/photo")]
    [InlineData("uploads/./photo")]
    [InlineData("uploads\\photo")]
    public async Task UnsupportedKeyCannotCauseANormalizedProbe(string unsupported)
    {
        var s3 = new FakeModerationS3();
        using var services = CreateServices(s3);
        var verifier = services.GetRequiredService<IModerationMediaObjectVerifier>();
        Assert.False(await verifier.AllExistAsync(["other-key", unsupported], CancellationToken.None));
        Assert.Equal(0, s3.ClientsBuilt);
        Assert.Empty(s3.Requests);
    }

    [Theory]
    [InlineData("/leading/slash", "//leading/slash")]
    [InlineData("media//duplicate/slash/", "/media//duplicate/slash/")]
    [InlineData("media/%2e%2e/#?", "/media/%252e%252e/%23%3F")]
    public async Task SupportedPathIsSentLiterallyToS3(string key, string expectedPath)
    {
        var s3 = new FakeModerationS3();
        using var services = CreateServices(s3);
        var verifier = services.GetRequiredService<IModerationMediaObjectVerifier>();
        Assert.True(await verifier.AllExistAsync([key], CancellationToken.None));
        Assert.Equal(expectedPath, Assert.Single(s3.Requests).PathAndQuery);
    }

    [Fact]
    public async Task NetworkErrorsAreUnavailableAndDoNotEscapeTheBoundary()
    {
        const string key = "private/key";
        var s3 = new FakeModerationS3 { Respond = _ => throw new HttpRequestException($"S3 failed for {key}") };
        using var services = CreateServices(s3);
        Assert.False(await services.GetRequiredService<IModerationMediaObjectVerifier>().AllExistAsync([key], CancellationToken.None));
        Assert.Single(s3.Requests);
    }

    [Fact]
    public async Task MetadataRequestsSuppressHttpTelemetryThatCouldIncludeObjectKeys()
    {
        var suppressed = false;
        var s3 = new FakeModerationS3 { Respond = _ =>
        {
            suppressed = Sdk.SuppressInstrumentation;
            return Task.FromResult(FakeModerationS3.Response(HttpStatusCode.OK, etag: true));
        } };
        using var services = CreateServices(s3);
        Assert.True(await services.GetRequiredService<IModerationMediaObjectVerifier>().AllExistAsync(["private/key"], CancellationToken.None));
        Assert.True(suppressed);
    }

    [Fact]
    public async Task CancelingAnInFlightHeadStopsVerification()
    {
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var s3 = new FakeModerationS3 { Respond = async token =>
        {
            entered.SetResult();
            await Task.Delay(Timeout.InfiniteTimeSpan, token);
            return FakeModerationS3.Response(HttpStatusCode.OK, etag: true);
        } };
        using var services = CreateServices(s3);
        using var caller = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        var pending = services.GetRequiredService<IModerationMediaObjectVerifier>().AllExistAsync(["first", "second"], caller.Token);
        await entered.Task.WaitAsync(caller.Token);
        await caller.CancelAsync();
        var canceled = await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending);
        Assert.Equal(caller.Token, canceled.CancellationToken);
        Assert.Single(s3.Requests);
    }

    private static ServiceProvider CreateServices(FakeModerationS3 s3)
    {
        using var configuration = FakeModerationS3.Configuration();
        var services = new ServiceCollection().AddModerationMediaVerification(configuration);
        s3.Register(services);
        return services.BuildServiceProvider();
    }
}