using System.Diagnostics.CodeAnalysis;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using Amazon;
using Amazon.S3;
using Amazon.S3.Model;
using ExpertBridge.Extensions.AWS;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using OpenTelemetry;

namespace ExpertBridge.Application.Services;

/// <summary>Opt-in registration for the existence check; independent of the hosts' storage-policy attestations.</summary>
public static partial class ModerationMediaVerificationRegistration
{
    private const string Section = "ModerationMediaVerification";
    private const string Client = "moderation-media-verification";

    /// <summary>Use the shared storage location, but not the upload/cleaner credentials or service.</summary>
    public static IServiceCollection AddModerationMediaVerification(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);
        var bucket = configuration[$"{AwsSettings.Section}:{nameof(AwsSettings.BucketName)}"];
        var region = configuration[$"{AwsSettings.Section}:{nameof(AwsSettings.Region)}"];
        var owner = configuration[$"{Section}:ExpectedBucketOwner"];
        if (!bool.TryParse(configuration[$"{Section}:Enabled"], out var enabled) || !enabled ||
            bucket is null || !BucketName().IsMatch(bucket) || bucket.Contains("..", StringComparison.Ordinal) ||
            IPAddress.TryParse(bucket, out _) || region is null || !RegionName().IsMatch(region) ||
            owner is null || !AccountId().IsMatch(owner))
        {
            return services;
        }

        // Use the AWS SDK credential chain with the deployment's scoped workload role, not AwsS3's static keys.
        // Resolve only when the verifier actually has a key to check.
        services.TryAddKeyedSingleton<IAmazonS3>(Client, (_, _) => new AmazonS3Client(new AmazonS3Config
        {
            RegionEndpoint = RegionEndpoint.GetBySystemName(region),
            IgnoreConfiguredEndpointUrls = true,
            LogResponse = false,
            LogMetrics = false,
            MaxErrorRetry = 1
        }));
        services.TryAddSingleton<IModerationMediaObjectVerifier>(sp => new S3ModerationMediaObjectVerifier(
            () => sp.GetRequiredKeyedService<IAmazonS3>(Client), bucket, owner));
        return services;
    }

    // Allow ordinary DNS bucket names, not ARNs, access point aliases or directory bucket names.
    [GeneratedRegex(@"\A(?!xn--|sthree-|amzn-s3-demo-)(?!.*(?:-s3alias|--ol-s3|\.mrap|--x-s3|--table-s3|--an)\z)[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\z")]
    private static partial Regex BucketName();

    [GeneratedRegex(@"\A[a-z]{2}(?:-[a-z0-9]+)+-[0-9]+\z")]
    private static partial Regex RegionName();

    [GeneratedRegex(@"\A[0-9]{12}\z")]
    private static partial Regex AccountId();
}

internal sealed class S3ModerationMediaObjectVerifier(Func<IAmazonS3> client, string bucket, string owner)
    : IModerationMediaObjectVerifier
{
    private static readonly UTF8Encoding StrictUtf8 = new(false, true);

    [SuppressMessage("Design", "CA1031:Do not catch general exception types",
        Justification = "Fail closed without propagating storage errors that could contain a private key or URL.")]
    public async Task<bool> AllExistAsync(IReadOnlyList<string> keys, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (keys.Count == 0) return true;

        // SDK diagnostic logging may include request URLs. Do not send keys when it is on; do not change global logging.
        if (AWSConfigs.LoggingConfig.LogTo != LoggingOptions.None || !keys.All(IsSupportedKey)) return false;

        // These hosts instrument HTTP by default. Storage paths must not be sent to tracing exporters.
        using var suppression = SuppressInstrumentationScope.Begin();
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(TimeSpan.FromSeconds(10));
        try
        {
            var s3 = client();
            foreach (var key in keys.Distinct(StringComparer.Ordinal))
            {
                deadline.Token.ThrowIfCancellationRequested();
                var response = await s3.GetObjectMetadataAsync(new GetObjectMetadataRequest
                {
                    BucketName = bucket, ExpectedBucketOwner = owner, Key = key
                }, deadline.Token);
                deadline.Token.ThrowIfCancellationRequested();
                if (response is not { HttpStatusCode: HttpStatusCode.OK, DeleteMarker: null or "false" } ||
                    string.IsNullOrWhiteSpace(response.ETag)) return false;
            }
            return true;
        }
        catch (Exception)
        {
            // This boundary intentionally exposes no SDK exceptions or response details: they may carry the key.
            // Missing, forbidden, failed and ambiguous checks all deny this attempt, without memoizing the failure.
            cancellationToken.ThrowIfCancellationRequested();
            return false;
        }
    }

    private static bool IsSupportedKey(string key)
    {
        // Do not probe a different key if a URI layer would normalize path segments or malformed text.
        if (string.IsNullOrWhiteSpace(key) || key.Length > 1024 || key.Contains('\\', StringComparison.Ordinal) || key.Any(char.IsControl) ||
            key.Split('/').Any(segment => segment is "." or "..")) return false;
        try { return StrictUtf8.GetByteCount(key) <= 1024; }
        catch (EncoderFallbackException) { return false; }
    }
}