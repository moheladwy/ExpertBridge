using Amazon;
using Amazon.Runtime;
using Amazon.S3;
using ExpertBridge.Application.Services;
using ExpertBridge.Contract.Requests.MediaObject;
using ExpertBridge.Core.Entities;
using ExpertBridge.Extensions.AWS;
using Microsoft.Extensions.Options;

namespace ExpertBridge.Tests.Unit.Services;

/// <summary>
///     The presigned upload contract (#477): one size limit, signed as <c>x-amz-meta-max-size</c>, and every signed
///     header value returned so clients can echo it verbatim.
/// </summary>
public sealed class S3ServiceTests : IDisposable
{
    private readonly AmazonS3Client _client = new(new BasicAWSCredentials("test-key", "test-secret"),
        new AmazonS3Config { RegionEndpoint = RegionEndpoint.EUCentral1 });

    public void Dispose() => _client.Dispose();

    [Fact]
    public async Task EverySignedHeader_IsReturnedWithTheValueThatWasSigned()
    {
        var service = Service(cacheControl: "public,max-age=600", configuredMaxSize: 1);

        var response = await service.GetPresignedPutUrlAsync(File(size: 2048));

        var signed = new Uri(response.Url).Query.TrimStart('?').Split('&')
            .Select(p => p.Split('=', 2))
            .Single(p => p[0] == "X-Amz-SignedHeaders")[1];
        var names = Uri.UnescapeDataString(signed).Split(';').Where(n => n != "host").ToList();
        names.ShouldNotBeEmpty();
        var returned = response.Headers.ToDictionary(h => h.Key.ToLowerInvariant(), h => h.Value);
        returned.Keys.ShouldBe(names, ignoreOrder: true);
        returned["cache-control"].ShouldBe("public,max-age=600");
        returned["x-amz-meta-cache-control"].ShouldBe("public,max-age=600");
        returned["x-amz-meta-file-size"].ShouldBe("2048");
        returned["x-amz-meta-file-key"].ShouldBe(response.Key);
        // The signed limit is the enforced one, not a separately configured value.
        returned["x-amz-meta-max-size"].ShouldBe(MediaUploadPolicy.MaxFileSizeBytes.ToString(
            System.Globalization.CultureInfo.InvariantCulture));
    }

    [Fact]
    public async Task HeaderNames_SurviveWebJsonSerialization()
    {
        // ASP.NET's web defaults camel-case properties but not dictionary keys; clients echo the names verbatim.
        var response = await Service(cacheControl: "c", configuredMaxSize: 1).GetPresignedPutUrlAsync(File(1));

        var json = System.Text.Json.JsonSerializer.Serialize(response,
            new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web));

        json.ShouldContain("\"headers\":{\"Cache-Control\":\"c\"");
        json.ShouldContain("\"x-amz-meta-max-size\":\"157286400\"");
    }

    [Fact]
    public async Task SizeLimit_IsTheSharedPolicyLimit()
    {
        var service = Service(cacheControl: "c", configuredMaxSize: 1);

        (await service.GetPresignedPutUrlAsync(File(MediaUploadPolicy.MaxFileSizeBytes))).Url.ShouldNotBeNullOrEmpty();
        await Should.ThrowAsync<InvalidOperationException>(() =>
            service.GetPresignedPutUrlAsync(File(MediaUploadPolicy.MaxFileSizeBytes + 1)));
    }

    [Fact]
    public void Policy_MatchesTheValueTheLegacyClientEchoes()
    {
        // The legacy client hard-codes 157286400 in x-amz-meta-max-size; until it reads the returned headers the
        // signed value must not change.
        MediaUploadPolicy.MaxFileSizeBytes.ShouldBe(157286400);
    }

    private S3Service Service(string cacheControl, long configuredMaxSize) => new(_client,
        new Snapshot(new AwsSettings
        {
            BucketName = "bucket", Region = "eu-central-1", CacheControl = cacheControl,
            MaxFileSize = configuredMaxSize
        }));

    private static FileMetadata File(long size) => new()
    {
        ContentType = "image/png", Type = "image", Name = "photo.png", Size = size, Extension = ".png"
    };

    private sealed class Snapshot(AwsSettings value) : IOptionsSnapshot<AwsSettings>
    {
        public AwsSettings Value => value;

        public AwsSettings Get(string? name) => value;
    }
}
