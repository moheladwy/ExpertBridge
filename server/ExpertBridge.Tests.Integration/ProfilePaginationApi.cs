using System.Security.Claims;
using System.Text.Json;
using ExpertBridge.Api.Controllers;
using ExpertBridge.Api.Services;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Application.Settings;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Hybrid;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using ZiggyCreatures.Caching.Fusion;

namespace ExpertBridge.Tests.Integration;

/// <summary>Executes real MVC routing, binding, validation, and serialization without starting production infrastructure.</summary>
internal sealed class ProfilePaginationApi : IAsyncDisposable
{
    private readonly ServiceProvider _services;
    private readonly RequestDelegate _pipeline;

    public ProfilePaginationApi(PostgresFixture? database = null, SqlCommandRecorder? recorder = null)
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton<IWebHostEnvironment>(new TestEnvironment());
        services.AddSingleton<IHostEnvironment>(sp => sp.GetRequiredService<IWebHostEnvironment>());
        services.AddSingleton<System.Diagnostics.DiagnosticListener>(new System.Diagnostics.DiagnosticListener("test"));
        services.AddSingleton<System.Diagnostics.DiagnosticSource>(sp => sp.GetRequiredService<System.Diagnostics.DiagnosticListener>());
        services.AddControllers().AddApplicationPart(typeof(ProfilesController).Assembly)
            .AddMvcOptions(o =>
            {
                o.CacheProfiles.Add("Default", new CacheProfile { Duration = 300 });
                o.CacheProfiles.Add(CacheProfiles.PersonalizedContent, new CacheProfile
                    { Duration = 180, Location = ResponseCacheLocation.Any, VaryByHeader = "Authorization" });
            });
        services.AddResponseCaching();
        services.AddFusionCache().AsHybridCache();
        services.AddAuthorization();
        services.AddHttpContextAccessor();
        services.AddScoped(_ => database?.CreateContext(recorder) ?? new ExpertBridgeDbContext(
            new DbContextOptionsBuilder<ExpertBridgeDbContext>()
                .UseNpgsql("Host=127.0.0.1;Port=1;Database=unused", options => options.UseVector()).Options));
        services.AddScoped<AuthorizationHelper>();
        services.AddScoped(sp => new ProfileService(sp.GetRequiredService<ExpertBridgeDbContext>(),
            sp.GetRequiredService<ILogger<ProfileService>>(), null!, null!, null!,
            sp.GetRequiredService<AuthorizationHelper>()));
        services.AddScoped(sp => new UserService(sp.GetRequiredService<AuthorizationHelper>(),
            sp.GetRequiredService<ExpertBridgeDbContext>(), null!, null!));
        services.AddScoped(sp => new PostService(sp.GetRequiredService<ExpertBridgeDbContext>(), null!, null!, null!,
            sp.GetRequiredService<ILogger<PostService>>(), sp.GetRequiredService<HybridCache>(), null!, null!, null!));
        services.AddScoped(sp => new CommentService(sp.GetRequiredService<ExpertBridgeDbContext>(), null!, null!, null!,
            sp.GetRequiredService<ILogger<CommentService>>(), null!, null!, null!));
        _services = services.BuildServiceProvider();
        var app = new ApplicationBuilder(_services);
        app.Use(async (context, next) =>
        {
            try { await next(context); }
            catch (ExpertBridge.Core.Exceptions.HttpNotFoundException) { context.Response.StatusCode = 404; }
        });
        app.UseRouting();
        app.UseAuthorization();
        app.UseResponseCaching();
        app.UseEndpoints(e => e.MapControllers());
        _pipeline = app.Build();
    }

    public async Task<(int Status, JsonElement Body, string CacheControl)> GetAsync(
        string path, string? email = null, bool bypassHttpCache = false)
    {
        await using var scope = _services.CreateAsyncScope();
        var context = new DefaultHttpContext { RequestServices = scope.ServiceProvider };
        var parts = path.Split('?', 2);
        context.Request.Method = "GET";
        context.Request.Host = new HostString("expertbridge.test");
        context.Request.Path = parts[0];
        context.Request.QueryString = parts.Length == 2 ? new QueryString("?" + parts[1]) : QueryString.Empty;
        if (bypassHttpCache)
            context.Request.Headers.CacheControl = "no-cache";
        if (email != null)
        {
            context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.Email, email)], "test"));
            context.Request.Headers.Authorization = "Bearer fixture";
        }
        var accessor = scope.ServiceProvider.GetRequiredService<IHttpContextAccessor>();
        accessor.HttpContext = context;
        await using var output = new MemoryStream();
        context.Response.Body = output;
        try
        {
            await _pipeline(context);
            output.Position = 0;
            var body = output.Length == 0 ? default : (await JsonDocument.ParseAsync(output)).RootElement.Clone();
            return (context.Response.StatusCode, body, context.Response.Headers.CacheControl.ToString());
        }
        finally { accessor.HttpContext = null; }
    }

    public ValueTask DisposeAsync() => _services.DisposeAsync();

    private sealed class TestEnvironment : IWebHostEnvironment
    {
        public string ApplicationName { get; set; } = typeof(ProfilesController).Assembly.GetName().Name!;
        public string EnvironmentName { get; set; } = "Testing";
        public string ContentRootPath { get; set; } = Directory.GetCurrentDirectory();
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
        public string WebRootPath { get; set; } = Directory.GetCurrentDirectory();
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
    }
}
