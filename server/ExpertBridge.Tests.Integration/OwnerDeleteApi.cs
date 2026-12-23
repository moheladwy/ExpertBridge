using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using ExpertBridge.Api.Controllers;
using ExpertBridge.Api.Extensions;
using ExpertBridge.Api.Filters;
using ExpertBridge.Api.Middleware;
using ExpertBridge.Api.Services;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Application.Settings;
using ExpertBridge.Contract.Requests.UpdateUserRequest;
using ExpertBridge.Data;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Protocols;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Microsoft.IdentityModel.Tokens;

namespace ExpertBridge.Tests.Integration;

// Real controller, JWT bearer handler and PostgreSQL. Only the issuer's metadata/signing key is local to the test.
internal sealed class OwnerDeleteApi : IAsyncDisposable
{
    public const string Issuer = "https://securetoken.google.com/owner-delete-integration";
    public const string ProjectId = "owner-delete-integration";
    private readonly WebApplication _app;
    private readonly HttpClient _client;
    private readonly RSA _key;

    private OwnerDeleteApi(WebApplication app, RSA key)
    {
        _app = app;
        _client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };
        _key = key;
    }

    public static async Task<OwnerDeleteApi> StartAsync(PostgresFixture database, bool? allowVerifiedEmailFallback = null)
    {
        var key = RSA.Create(2048);
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        if (allowVerifiedEmailFallback is { } allow)
        {
            builder.Configuration["OwnerDelete:AllowVerifiedEmailFallback"] = allow ? "true" : "false";
        }
        builder.Configuration["Firebase:ProjectId"] = ProjectId;
        builder.Configuration["Authentication:Firebase:Issuer"] = Issuer;
        builder.Configuration["ConnectionStrings:Postgresql"] = database.ConnectionString;
        builder.AddFirebaseAuthentication();
        builder.Services.PostConfigure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, options =>
        {
            var metadata = new OpenIdConnectConfiguration { Issuer = Issuer };
            metadata.SigningKeys.Add(new RsaSecurityKey(key));
            options.ConfigurationManager = new StaticConfigurationManager<OpenIdConnectConfiguration>(metadata);
        });
        builder.Services.AddControllers(options =>
            {
                options.Filters.Add<ValidationFilter>();
                options.CacheProfiles.Add(CacheProfiles.PersonalizedContent, new CacheProfile { Duration = 180 });
            })
            .AddApplicationPart(typeof(UsersController).Assembly);
        builder.Services.AddDatabase(builder.Configuration);
        builder.Services.AddHttpContextAccessor();
        builder.Services.AddDomainServices();
        // The operations under test don't use broker, object storage, notification or cache dependencies.
        builder.Services.AddScoped(sp => new UserService(sp.GetRequiredService<AuthorizationHelper>(),
            sp.GetRequiredService<ExpertBridgeDbContext>(), null!, new UpdateUserRequestValidator()));
        builder.Services.AddScoped(sp => new PostService(sp.GetRequiredService<ExpertBridgeDbContext>(), null!, null!, null!,
            sp.GetRequiredService<ILogger<PostService>>(), null!, null!, null!, null!));
        builder.Services.AddScoped(sp => new CommentService(sp.GetRequiredService<ExpertBridgeDbContext>(), null!, null!, null!,
            sp.GetRequiredService<ILogger<CommentService>>(), null!, null!, null!));
        builder.Services.AddScoped(sp => new ProfileService(sp.GetRequiredService<ExpertBridgeDbContext>(),
            sp.GetRequiredService<ILogger<ProfileService>>(), null!, null!, null!, sp.GetRequiredService<AuthorizationHelper>()));

        var app = builder.Build();
        app.UseMiddleware<GlobalExceptionMiddleware>();
        app.UseRouting();
        app.UseAuthentication();
        app.UseAuthorization();
        app.UseMiddleware<EmailVerifiedMiddleware>();
        app.MapControllers();
        try
        {
            await app.StartAsync();
            return new OwnerDeleteApi(app, key);
        }
        catch
        {
            await app.DisposeAsync();
            key.Dispose();
            throw;
        }
    }

    public string Token(string? subject, string email, bool emailVerified = true, string issuer = Issuer,
        string audience = ProjectId, DateTime? expires = null, RSA? key = null)
    {
        var claims = new Dictionary<string, object> { ["email"] = email, ["email_verified"] = emailVerified };
        if (subject != null)
        {
            claims.Add("sub", subject);
        }

        return new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Issuer = issuer, Audience = audience, Claims = claims, NotBefore = DateTime.UtcNow.AddHours(-2),
            Expires = expires ?? DateTime.UtcNow.AddMinutes(10),
            SigningCredentials = new SigningCredentials(new RsaSecurityKey(key ?? _key), SecurityAlgorithms.RsaSha256)
        });
    }

    public Task<HttpResponseMessage> PutUserAsync(string token, string email, string? providerId, bool emailVerified = true) =>
        SendAsync(HttpMethod.Put, "/api/users", token, JsonContent.Create(new
        {
            email, providerId, isEmailVerified = emailVerified,
            firstName = "Test", lastName = "Owner", profilePictureUrl = "https://example.test/avatar"
        }));

    public async Task<HttpResponseMessage> SendAsync(HttpMethod method, string path, string? token = null,
        HttpContent? content = null)
    {
        using var request = new HttpRequestMessage(method, path) { Content = content };
        if (token != null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }
        return await _client.SendAsync(request);
    }

    public async ValueTask DisposeAsync()
    {
        _client.Dispose();
        await _app.DisposeAsync();
        _key.Dispose();
    }
}