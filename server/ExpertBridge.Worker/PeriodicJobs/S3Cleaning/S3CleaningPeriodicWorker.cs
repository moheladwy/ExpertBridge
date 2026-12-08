// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using Amazon.S3;
using Amazon.S3.Model;
using ExpertBridge.Application.Services;
using ExpertBridge.Extensions.AWS;
using Microsoft.Extensions.Options;
using Quartz;

namespace ExpertBridge.Worker.PeriodicJobs.S3Cleaning;

/// <summary>Reserves unprotected media keys before deleting storage objects and finalizes acknowledged keys only.</summary>
[DisallowConcurrentExecution]
internal sealed class S3CleaningPeriodicWorker(
    ILogger<S3CleaningPeriodicWorker> logger,
    MediaPurgeStore purgeStore,
    IAmazonS3 s3Client,
    IOptionsSnapshot<AwsSettings> awsSettings,
    IConfiguration configuration) : IJob
{
    private const int S3BatchLimit = 1000;

    internal static bool IsEnabled(IConfiguration configuration) =>
        bool.TryParse(configuration["S3Cleaning:Enabled"], out var enabled) && enabled;

    public async Task Execute(IJobExecutionContext context)
    {
        // A prior release can leave a durable job and trigger in the Quartz store.
        if (!IsEnabled(configuration))
        {
            return;
        }

        var ct = context.CancellationToken;
        var bucket = awsSettings.Value.BucketName;
        ArgumentException.ThrowIfNullOrWhiteSpace(bucket);
        var cutoff = DateTime.UtcNow.AddHours(-1);
        var candidates = await purgeStore.FindWorkAsync(bucket, cutoff, ct);
        foreach (var batch in candidates.Chunk(S3BatchLimit))
        {
            ct.ThrowIfCancellationRequested();
            // S3 is never called while holding database locks. Committed reservations prevent concurrent key reuse.
            var reserved = await purgeStore.ReserveAsync(bucket, batch, cutoff, ct);
            if (reserved.Length == 0)
            {
                continue;
            }

            DeleteObjectsResponse response;
            try
            {
                response = await s3Client.DeleteObjectsAsync(new DeleteObjectsRequest
                {
                    BucketName = bucket,
                    Quiet = false,
                    Objects = reserved.Select(key => new KeyVersion { Key = key }).ToList()
                }, ct);
            }
            catch (DeleteObjectsException ex) when (ex.Response is not null)
            {
                // The SDK throws for per-key failures even when S3 acknowledged other keys in this batch.
                response = ex.Response;
            }

            var errors = response.DeleteErrors?.Select(error => error.Key).ToHashSet(StringComparer.Ordinal) ?? [];
            var acknowledgments = (int)response.HttpStatusCode is >= 200 and < 300
                ? response.DeletedObjects?.Select(item => item.Key)
                    .Intersect(reserved, StringComparer.Ordinal).Where(key => !errors.Contains(key)).ToArray() ?? []
                : [];
            if (acknowledgments.Length > 0)
            {
                await purgeStore.ConfirmAsync(bucket, acknowledgments, ct);
            }
            if (acknowledgments.Length != reserved.Length)
            {
                logger.LogWarning("S3 did not confirm {PendingKeyCount} of {ReservedKeyCount} reserved media keys; they remain pending",
                    reserved.Length - acknowledgments.Length, reserved.Length);
            }
        }
    }
}
