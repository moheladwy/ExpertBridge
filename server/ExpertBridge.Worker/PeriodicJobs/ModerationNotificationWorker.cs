using ExpertBridge.Worker.Services;

namespace ExpertBridge.Worker.PeriodicJobs;

/// <summary>Polls the content outbox without leaving a persistent scheduler trigger on disabled hosts.</summary>
internal sealed class ModerationNotificationWorker(IServiceScopeFactory scopes, TimeProvider clock,
    ILogger<ModerationNotificationWorker> logger) : BackgroundService
{
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(15);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(PollInterval, clock);
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                await scope.ServiceProvider.GetRequiredService<ModerationNotificationDispatcher>()
                    .DispatchPendingAsync(stoppingToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !stoppingToken.IsCancellationRequested)
            {
                logger.LogError(ex, "Moderation notification dispatch failed; pending work remains retryable");
            }
        }
    }
}

/// <summary>Startup-only deployment attestations; default off and no connection or DDL at registration.</summary>
internal static class ModerationNotificationWorkerRegistration
{
    public static IServiceCollection AddModerationNotificationDispatch(this IServiceCollection services,
        IConfiguration configuration)
    {
        const string section = "ModerationNotificationDispatch";
        if (configuration.GetValue<bool>($"{section}:Enabled") &&
            configuration.GetValue<bool>($"{section}:ContentSchemaVerified") &&
            configuration.GetValue<bool>($"{section}:LegacyWorkersQuiesced") &&
            configuration.GetValue<bool>($"{section}:BackplaneVerified") &&
            !string.IsNullOrWhiteSpace(configuration.GetConnectionString("Redis")))
        {
            services.AddScoped<ModerationNotificationDispatcher>();
            services.AddHostedService<ModerationNotificationWorker>();
        }
        return services;
    }
}
