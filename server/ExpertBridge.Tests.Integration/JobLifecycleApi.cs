using System.Reflection;
using System.Security.Claims;
using System.Text.Encodings.Web;
using System.Text.Json.Serialization;
using ExpertBridge.Api.Controllers;
using ExpertBridge.Api.Middleware;
using ExpertBridge.Api.Services;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Application.Services;
using ExpertBridge.Application.Settings;
using ExpertBridge.Contract.Requests.ApplyToJobPosting;
using ExpertBridge.Contract.Requests.CreateJobOffer;
using ExpertBridge.Contract.Requests.CreateJobPosting;
using ExpertBridge.Contract.Requests.EditJobPosting;
using ExpertBridge.Contract.Requests.UpdateJobStatus;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Data.Interceptors;
using ExpertBridge.Notifications;
using FluentValidation;
using MassTransit;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Caching.Hybrid;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;
using Npgsql;
using ZiggyCreatures.Caching.Fusion;

namespace ExpertBridge.Tests.Integration;

internal static class JobLifecycleApi
{
    public static async Task<WebApplication> StartAsync(PostgresFixture database, IInterceptor? interceptor = null,
        RecipientRealtimePublisher? realtime = null, string? applicationName = null, IPublishEndpoint? publisher = null)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        var services = builder.Services;
        services.AddControllers(o =>
            {
                o.CacheProfiles.Add(CacheProfiles.Default,
                    new CacheProfile { Duration = 300, Location = ResponseCacheLocation.Any });
                o.CacheProfiles.Add(CacheProfiles.PersonalizedContent,
                    new CacheProfile { Duration = 180, Location = ResponseCacheLocation.Any, VaryByHeader = "Authorization" });
            })
            .AddApplicationPart(typeof(JobsController).Assembly)
            .AddJsonOptions(o => o.JsonSerializerOptions.Converters.Add(new JsonStringEnumConverter()));
        services.AddResponseCaching();
        services.AddFusionCache().AsHybridCache();
        services.AddAuthorization();
        services.AddAuthentication("fixture").AddScheme<AuthenticationSchemeOptions, FixtureAuthentication>("fixture", _ => { });
        services.AddHttpContextAccessor();
        services.AddDbContextFactory<ExpertBridgeDbContext>(o =>
        {
            var connection = new NpgsqlConnectionStringBuilder(database.ConnectionString);
            if (applicationName is not null) connection.ApplicationName = applicationName;
            o.UseNpgsql(connection.ConnectionString, pg => pg.UseVector().EnableRetryOnFailure(2));
            o.AddInterceptors(new SoftDeleteInterceptor());
            if (interceptor is not null) o.AddInterceptors(interceptor);
        });
        services.AddScoped<AuthorizationHelper>();
        services.AddScoped(sp => new UserService(sp.GetRequiredService<AuthorizationHelper>(),
            sp.GetRequiredService<ExpertBridgeDbContext>(), null!, null!));
        services.AddSingleton(publisher ?? DispatchProxy.Create<IPublishEndpoint, JobAcceptanceConcurrencyTests.PublishEndpointProxy>());
        services.AddScoped<NotificationFacade>();
        services.AddScoped<NotificationsService>();
        services.AddScoped<IValidator<CreateJobOfferRequest>, CreateJobOfferRequestValidator>();
        services.AddScoped<IValidator<UpdateJobStatusRequest>, UpdateJobStatusRequestValidator>();
        if (realtime is not null) services.AddSingleton(realtime);
        services.AddScoped<JobService>();
        services.AddScoped<TaggingService>();
        services.AddScoped(sp => new JobPostingService(sp.GetRequiredService<ExpertBridgeDbContext>(), null!, sp.GetRequiredService<TaggingService>(),
            sp.GetRequiredService<NotificationFacade>(), sp.GetRequiredService<HybridCache>(),
            sp.GetRequiredService<ILogger<JobPostingService>>(), sp.GetRequiredService<IPublishEndpoint>(),
            new InlineValidator<CreateJobPostingRequest>(), new InlineValidator<EditJobPostingRequest>(),
            new InlineValidator<ApplyToJobPostingRequest>()));

        var app = builder.Build();
        app.UseMiddleware<GlobalExceptionMiddleware>();
        app.UseRouting();
        app.UseAuthentication();
        app.UseAuthorization();
        app.UseMiddleware<EmailVerifiedMiddleware>();
        app.UseResponseCaching();
        app.Use(async (context, next) =>
        {
            context.Response.GetTypedHeaders().CacheControl = new CacheControlHeaderValue { Private = true };
            await next();
        });
        app.MapControllers();
        await app.StartAsync();
        return app;
    }

    internal sealed class FixtureAuthentication(IOptionsMonitor<AuthenticationSchemeOptions> options,
        ILoggerFactory logger, UrlEncoder encoder) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            var email = Request.Headers["X-Test-Email"].ToString();
            if (email.Length == 0) return Task.FromResult(AuthenticateResult.NoResult());
            var principal = new ClaimsPrincipal(new VerifiedFirebaseIdentity(new ClaimsIdentity("fixture"),
                "https://fixture.invalid", email, email, !Request.Headers.ContainsKey("X-Test-Unverified")));
            return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(principal, Scheme.Name)));
        }
    }
}
