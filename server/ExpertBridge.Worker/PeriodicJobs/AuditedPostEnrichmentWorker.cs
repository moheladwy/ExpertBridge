using ExpertBridge.Contract.Responses;
using ExpertBridge.Worker.Services;
using Microsoft.Extensions.DependencyInjection.Extensions;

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
    /// <summary>
    ///     Startup-only gate; durable intents may accumulate without any model calls while off. While off (the default),
    ///     regular Posts are enriched by the generation-checked legacy route instead; while on, that route is inert.
    /// </summary>
    public static IServiceCollection AddAuditedPostEnrichment(this IServiceCollection services, IConfiguration configuration)
    {
        var mode = AuditedPostEnrichmentMode.FromConfiguration(configuration);
        var enabled = mode.IsEnabled;
        services.TryAddSingleton(mode);
        services.AddScoped<IPostTagModel, PostTagModel>();
        services.AddScoped<LegacyPostEnrichment>();
        if (enabled)
        {
            services.AddScoped<AuditedPostEnrichmentDispatcher>();
            services.AddHostedService<AuditedPostEnrichmentWorker>();
        }
        return services;
    }

    private sealed class PostTagModel(AiPostTaggingService model) : IPostTagModel
    {
        public Task<PostCategorizerResponse?> GenerateTagsAsync(string title, string body) =>
            model.GeneratePostTagsAsync(title, body, []);
    }
}
