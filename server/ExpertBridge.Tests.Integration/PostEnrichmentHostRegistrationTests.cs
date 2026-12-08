using ExpertBridge.Worker.PeriodicJobs;
using ExpertBridge.Worker.Services;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace ExpertBridge.Tests.Integration;

public sealed class PostEnrichmentHostRegistrationTests
{
    private static readonly string[] Flags = ["Enabled", "ContentSchemaVerified", "LegacyWorkersQuiesced"];

    [Theory]
    [InlineData(null, false)]
    [InlineData("all", true)]
    [InlineData("Enabled", false)]
    [InlineData("ContentSchemaVerified", false)]
    [InlineData("LegacyWorkersQuiesced", false)]
    public void StartsOnlyWithExplicitSchemaAndCutoverAttestations(string? omitted, bool enabled)
    {
        var settings = Flags.Where(flag => omitted is not null && flag != omitted)
            .ToDictionary(flag => $"AuditedPostEnrichment:{flag}", _ => (string?)"true");
        var config = new ConfigurationBuilder().AddInMemoryCollection(settings).Build();
        var services = new ServiceCollection().AddAuditedPostEnrichment(config);

        services.Any(s => s.ServiceType == typeof(AuditedPostEnrichmentDispatcher)).ShouldBe(enabled);
        services.Any(s => s.ServiceType == typeof(IAuditedPostTagger)).ShouldBe(enabled);
        services.Any(s => s.ServiceType == typeof(IHostedService) && s.ImplementationType == typeof(AuditedPostEnrichmentWorker))
            .ShouldBe(enabled);
    }
}
