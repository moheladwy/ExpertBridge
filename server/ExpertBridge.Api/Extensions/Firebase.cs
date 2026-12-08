using System.Security.Claims;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Application.Services;
using ExpertBridge.Application.Settings;
using ExpertBridge.Core.Entities.Users;
using FirebaseAdmin;
using FirebaseAdmin.Auth;
using FirebaseAdmin.Messaging;
using Google.Apis.Auth.OAuth2;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Http;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace ExpertBridge.Api.Extensions;

/// <summary>
///     Provides extension methods for adding Firebase services to the application builder.
/// </summary>
internal static class Firebase
{
    /// <summary>
    ///     Adds the Firebase app, auth, and messaging services to the application builder.
    /// </summary>
    /// <param name="builder">
    ///     The WebApplicationBuilder to add the Firebase services to.
    /// </param>
    public static TBuilder AddFirebaseApp<TBuilder>(this TBuilder builder)
        where TBuilder : IHostApplicationBuilder
    {
        var firebaseApp = FirebaseApp.Create(new AppOptions
        {
            Credential = GoogleCredential.FromFile("FirebaseOAuthCredentialsExpertBridge.json")
        });
        var firebaseAuth = FirebaseAuth.GetAuth(firebaseApp);
        var firebaseMessaging = FirebaseMessaging.GetMessaging(firebaseApp);

        builder.Services.AddSingleton(firebaseApp);
        builder.Services.AddSingleton(firebaseAuth);
        builder.Services.AddSingleton(firebaseMessaging);

        return builder;
    }

    /// <summary>
    ///     Adds the HttpClient service for the Firebase service.
    /// </summary>
    /// <param name="builder">
    ///     The WebApplicationBuilder to add the HttpClient service to.
    /// </param>
    public static TBuilder AddHttpClientForFirebaseService<TBuilder>(this TBuilder builder)
        where TBuilder : IHostApplicationBuilder
    {
        var settings = builder.Configuration.GetSection("Firebase").Get<FirebaseSettings>()!;

        builder.Services.AddHttpClient<FirebaseAuthService>(httpClient =>
            {
                httpClient.BaseAddress = new Uri(settings.AuthenticationTokenUri);
            })
            .AddStandardResilienceHandler();

        return builder;
    }

    /// <summary>
    ///     Adds the Firebase authentication service to the application builder.
    /// </summary>
    /// <param name="builder">builder — The WebApplicationBuilder to add the Firebase authentication services to</param>
    public static TBuilder AddFirebaseAuthentication<TBuilder>(this TBuilder builder)
        where TBuilder : IHostApplicationBuilder
    {
        var config = builder.Configuration.GetSection("Firebase").Get<FirebaseSettings>()!;
        var authSettings = builder.Configuration.GetSection("Authentication:Firebase").Get<FirebaseAuthSettings>()!;

        builder.Services
            .AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
            .AddJwtBearer(options =>
            {
                options.IncludeErrorDetails = false;
                options.Authority = authSettings.Issuer;
                // Preserve ClaimTypes.Email for legacy callers. For bindings, read raw JWT fields after validation.
                options.MapInboundClaims = true;
                options.TokenValidationParameters = new TokenValidationParameters
                {
                    ValidateIssuer = true,
                    ValidIssuer = authSettings.Issuer,
                    // Do not accept another issuer advertised by metadata as a substitute for this Firebase project.
                    IssuerValidator = (issuer, _, _) => string.Equals(issuer, authSettings.Issuer, StringComparison.Ordinal)
                        ? issuer
                        : throw new SecurityTokenInvalidIssuerException("Unexpected Firebase issuer."),
                    ValidateAudience = true,
                    ValidAudience = config.ProjectId,
                    IgnoreTrailingSlashWhenValidatingAudience = false,
                    ValidateLifetime = true,
                    RequireSignedTokens = true,
                    ValidateIssuerSigningKey = true,
                    ValidAlgorithms = [SecurityAlgorithms.RsaSha256]
                };
                options.Events = new JwtBearerEvents
                {
                    OnTokenValidated = context =>
                    {
                        if (context.SecurityToken is not JsonWebToken token ||
                            context.Principal?.Identity is not ClaimsIdentity { IsAuthenticated: true } identity ||
                            string.IsNullOrWhiteSpace(token.Subject) ||
                            token.Subject.Length > FirebaseIdentityBinding.MaxSubjectLength || token.Subject.Contains('\0') ||
                            token.Issuer.Length > FirebaseIdentityBinding.MaxIssuerLength)
                        {
                            context.Fail("Missing or invalid Firebase identity.");
                            return Task.CompletedTask;
                        }

                        token.TryGetPayloadValue<string>("email", out var email);
                        token.TryGetPayloadValue<bool>("email_verified", out var emailVerified);
                        context.Principal = new ClaimsPrincipal(new VerifiedFirebaseIdentity(identity, token.Issuer,
                            token.Subject, email, emailVerified));
                        return Task.CompletedTask;
                    },
                    OnMessageReceived = context =>
                    {
                        var accessToken = context.Request.Query["access_token"];
                        var path = context.Request.Path;
                        if (!string.IsNullOrEmpty(accessToken)
                            && (path.StartsWithSegments("/api/notificationsHub")
                                || path.StartsWithSegments("/api/messagingHub")))
                        {
                            context.Token = accessToken;
                        }

                        return Task.CompletedTask;
                    }
                };
            });

        builder.Services.AddAuthorization();

        return builder;
    }
}
