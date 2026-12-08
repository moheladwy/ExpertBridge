# Moderation media verifier deployment handoff

Leave the verifier and the Admin restore / audited AI gates disabled until the storage and deployment checks in [the approved #367 plan](issue-367-deletion-audit-and-restore-plan.md) have been separately completed. An S3 `HeadObject` success only reports that the exact current object exists at the instant of the request. It does not show that the object is private, immutable, version-pinned, outside lifecycle expiry, or safe to restore. The verifier does not change read URLs, storage or IAM policy, or cleanup.

Admin and Worker read this verifier configuration on startup. The opt-in is absent (disabled) by default. Change it with a host restart; do not turn on the existing readiness flags merely because the verifier is configured.

| Environment variable | Purpose |
| --- | --- |
| `ModerationMediaVerification__Enabled` | Explicit opt-in; use `true` only after review. |
| `ModerationMediaVerification__ExpectedBucketOwner` | The trusted bucket owner's 12-digit AWS account ID. Sent on every HEAD request; a mismatch fails closed. |
| `AwsS3__BucketName` | The same ordinary AWS S3 bucket that holds the application's media. Set it consistently across the deployment. No access point, endpoint URL or caller-supplied bucket. |
| `AwsS3__Region` | The bucket's actual AWS region. |

The verifier uses the AWS SDK credential chain, separate from `AwsS3__AwsKey` and `AwsS3__AwsSecret` used by existing services. Supply a scoped workload identity. S3 authorizes HEAD using `s3:GetObject`, which also permits downloads; the verifier code only issues HEAD. Scope any grant to the approved media object resources in that bucket. No new `s3:ListBucket`, write/delete or bucket policy permissions are needed for the verifier. A missing object can return 403 without list permission; missing, denied, timed-out and inconclusive checks all block this attempt. Admin can retry a `409 media_unavailable`; negative AI work stays unprocessed for a later periodic delivery. Keep SDK diagnostic logging off and do not capture raw S3 request paths in infrastructure telemetry.