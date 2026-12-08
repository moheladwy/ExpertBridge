using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities.ContentDeletion;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;

namespace ExpertBridge.Worker.Services;

public sealed class AuditedAiModerationOptions
{
    public const string Section = "AuditedAiModeration";
    public bool Enabled { get; set; }
    public bool ContentSchemaVerified { get; set; }
    public bool PrivateImmutableMediaVerified { get; set; }
    public bool LegacyWorkersQuiesced { get; set; }
    public string? SystemActorId { get; set; }
}

/// <summary>Registers the Worker pipeline and its independently opted-in storage verifier.</summary>
public static class AuditedAiModerationRegistration
{
    /// <summary>Adds the versioned AI moderation services without enabling them.</summary>
    public static IServiceCollection AddAuditedAiModeration(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        // The handler routes clean Post decisions by the same enrichment decision as AddAuditedPostEnrichment.
        services.TryAddSingleton(AuditedPostEnrichmentMode.FromConfiguration(configuration));
        return services.AddModerationMediaVerification(configuration)
            .Configure<AuditedAiModerationOptions>(configuration.GetSection(AuditedAiModerationOptions.Section))
            .AddScoped<AuditedAiModerationReadiness>()
            .AddScoped<AuditedAiModerationHandler>()
            .AddScoped<ModerationContentCommand>()
            .AddScoped<IModerationMediaGate, SqlModerationMediaGate>();
    }
}

/// <summary>Deployment attestations, not runtime proofs.</summary>
public sealed class AuditedAiModerationReadiness(IOptions<AuditedAiModerationOptions> options, TimeProvider clock,
    IModerationMediaObjectVerifier? verifier = null)
{
    public DateTimeOffset UtcNow => clock.GetUtcNow();

    public TrustedModerationActor? Actor
    {
        get
        {
            var value = options.Value;
            return value.Enabled && value.ContentSchemaVerified && value.PrivateImmutableMediaVerified &&
                   value.LegacyWorkersQuiesced && verifier is not null &&
                   value.SystemActorId is { Length: <= ContentDeletionAuditConfiguration.ActorIdMaxLength } id &&
                   !string.IsNullOrWhiteSpace(id)
                ? TrustedModerationActor.FromConfiguredAi(id) : null;
        }
    }

    public bool Accepts(string? targetId, long? generation, DateTimeOffset? expiresAt) =>
        !string.IsNullOrWhiteSpace(targetId) && generation is > 0 && expiresAt > UtcNow;
}
