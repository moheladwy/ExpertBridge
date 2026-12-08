using ExpertBridge.Contract.Responses;
using ExpertBridge.Worker.Services;

namespace ExpertBridge.Worker.PeriodicJobs;

/// <summary>Polls the Post outbox without a legacy broker payload or persistent scheduler trigger.</summary>
internal sealed class AuditedPostEnrichmentWorker(IServiceScopeFactory scopes, TimeProvider clock,
    ILogger<AuditedPostEnrichmentWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(15), clock);
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                await scope.ServiceProvider.GetRequiredService<AuditedPostEnrichmentDispatcher>()
                    .DispatchPendingAsync(stoppingToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !stoppingToken.IsCancellationRequested)
            {
                logger.LogError("Could not poll the Post enrichment outbox; work remains retryable ({ErrorType})",
                    ex.GetType().Name);
            }
        }
    }
}

internal static class AuditedPostEnrichmentWorkerRegistration
{
    /// <summary>Startup-only gate; durable intents may accumulate without any model calls while off.</summary>
    public static IServiceCollection AddAuditedPostEnrichment(this IServiceCollection services, IConfiguration configuration)
    {
        const string section = "AuditedPostEnrichment";
        if (configuration.GetValue<bool>($"{section}:Enabled") &&
            configuration.GetValue<bool>($"{section}:ContentSchemaVerified") &&
            configuration.GetValue<bool>($"{section}:LegacyWorkersQuiesced"))
        {
            services.AddScoped<IAuditedPostTagger, AuditedPostTagger>();
            services.AddScoped<AuditedPostEnrichmentDispatcher>();
            services.AddHostedService<AuditedPostEnrichmentWorker>();
        }
        return services;
    }

    private sealed class AuditedPostTagger(AiPostTaggingService model) : IAuditedPostTagger
    {
        public Task<PostCategorizerResponse?> GenerateTagsAsync(string title, string body) =>
            model.GeneratePostTagsAsync(title, body, []);
    }
}
