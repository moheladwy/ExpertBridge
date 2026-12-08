using System.Net;
using Amazon;
using Amazon.Runtime;
using Amazon.S3;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace ExpertBridge.Tests.Integration;

// Every AWS SDK request is handled in memory, including errors. No credentials or endpoints are discovered.
internal sealed class FakeModerationS3
{
    internal const string Bucket = "moderation-media-test";
    internal const string Owner = "123456789012";
    internal static readonly Dictionary<string, string?> Settings = new()
    {
        ["ModerationMediaVerification:Enabled"] = "true",
        ["ModerationMediaVerification:ExpectedBucketOwner"] = Owner,
        ["AwsS3:BucketName"] = Bucket,
        ["AwsS3:Region"] = "us-east-1"
    };

    internal List<(HttpMethod Method, string Host, string PathAndQuery, string Owner)> Requests { get; } = [];
    internal int ClientsBuilt { get; private set; }
    internal Func<CancellationToken, Task<HttpResponseMessage>> Respond { get; set; } =
        _ => Task.FromResult(Response(HttpStatusCode.OK, etag: true));

    internal void Register(IServiceCollection services) => services.AddKeyedSingleton<IAmazonS3>(
        "moderation-media-verification", (_, _) =>
        {
            ClientsBuilt++;
            return new AmazonS3Client(new BasicAWSCredentials("fake-access-key", "fake-secret-key"), new AmazonS3Config
            {
                RegionEndpoint = RegionEndpoint.USEast1, MaxErrorRetry = 0, IgnoreConfiguredEndpointUrls = true,
                HttpClientFactory = new Factory(new Transport(this))
            });
        });

    internal static ConfigurationManager Configuration()
    {
        var configuration = new ConfigurationManager();
        configuration.AddInMemoryCollection(Settings);
        return configuration;
    }

    internal static HttpResponseMessage Response(HttpStatusCode status, bool etag = false, bool marker = false)
    {
        var response = new HttpResponseMessage(status);
        if (etag) response.Headers.ETag = new("\"present\"");
        if (marker) response.Headers.Add("x-amz-delete-marker", "true");
        return response;
    }

    private sealed class Factory(Transport transport) : HttpClientFactory
    {
        public override HttpClient CreateHttpClient(IClientConfig clientConfig) => new(transport, disposeHandler: false);

        public override bool UseSDKHttpClientCaching(IClientConfig clientConfig) => false;
    }

    private sealed class Transport(FakeModerationS3 fake) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var uri = request.RequestUri!;
            var owner = request.Headers.TryGetValues("x-amz-expected-bucket-owner", out var values)
                ? Assert.Single(values) : "";
            fake.Requests.Add((request.Method, uri.Host, uri.PathAndQuery, owner));
            return fake.Respond(cancellationToken);
        }
    }
}