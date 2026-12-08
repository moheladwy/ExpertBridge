using ExpertBridge.Worker.PeriodicJobs;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace ExpertBridge.Tests.Integration;

public sealed class ModerationNotificationHostRegistrationTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("Enabled")]
    [InlineData("ContentSchemaVerified")]
    [InlineData("LegacyWorkersQuiesced")]
    [InlineData("BackplaneVerified")]
    [InlineData("Redis")]
    [InlineData("")]
    public void StartsDispatcherOnlyWhenAllRolloutPrerequisitesAreConfigured(string? omitted)
    {
        var settings = new Dictionary<string, string?>();
        if (omitted is not null)
        {
            foreach (var flag in new[] { "Enabled", "ContentSchemaVerified", "LegacyWorkersQuiesced", "BackplaneVerified" })
            {
                if (omitted != flag) settings[$"ModerationNotificationDispatch:{flag}"] = "true";
            }
            if (omitted != "Redis") settings["ConnectionStrings:Redis"] = "127.0.0.1:1";
        }
        var config = new ConfigurationBuilder().AddInMemoryCollection(settings).Build();
        var services = new ServiceCollection().AddModerationNotificationDispatch(config);
        var scheduler = services.Where(s => s.ServiceType == typeof(IHostedService) &&
                                            s.ImplementationType == typeof(ModerationNotificationWorker));
        if (omitted == "") Assert.Single(scheduler);
        else Assert.Empty(scheduler);
    }
}
