using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities.ContentDeletion;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Options;

namespace ExpertBridge.Admin.Services;

internal static class AdminModerationEndpoints
{
    private static readonly PathString ApiPath = new("/api/admin");
    private static readonly PathString CircuitPath = new("/_blazor");
    private const int RestoreBodyLimit = 1024;

    internal static void AddAdminModeration(this IServiceCollection services)
    {
        services.AddAuthorizationBuilder().AddPolicy(AdminModerationAccess.Policy, policy => policy
            .AddAuthenticationSchemes(IdentityConstants.ApplicationScheme).RequireAuthenticatedUser()
            .AddRequirements(new AdminModerationRequirement()));
        services.AddSingleton(TimeProvider.System);
        services.AddScoped<AdminModerationAccess>();
        services.AddScoped<IAuthorizationHandler>(sp => sp.GetRequiredService<AdminModerationAccess>());
        services.AddScoped<AdminDeletedContent>();
        services.AddScoped<AdminContentRestore>();
        services.AddScoped<AdminReportedContentDelete>();
        services.AddScoped<AdminReportResolution>();
        services.AddScoped<AdminTagManagement>();
        services.AddScoped<AdminUserProfiles>();
        services.AddSingleton<AdminRestoreReadiness>();
        services.AddSingleton<AdminRestoreLimiter>();
        services.AddScoped<ModerationContentCommand>();
        services.AddSingleton<IModerationMediaGate, SqlModerationMediaGate>();

        services.PostConfigure<CookieAuthenticationOptions>(IdentityConstants.ApplicationScheme, cookie =>
        {
            var validate = cookie.Events.OnValidatePrincipal;
            cookie.Events.OnValidatePrincipal = async context =>
            {
                await validate(context);
                AdminModerationAccess.RecordTicketExpiration(context);
            };
            var login = cookie.Events.OnRedirectToLogin;
            cookie.Events.OnRedirectToLogin = context => context.Request.Path.StartsWithSegments(ApiPath)
                ? SetStatus(context.Response, 401) : login(context);
            var denied = cookie.Events.OnRedirectToAccessDenied;
            cookie.Events.OnRedirectToAccessDenied = context => context.Request.Path.StartsWithSegments(ApiPath)
                ? SetStatus(context.Response, 403) : denied(context);
        });
    }

    internal static void UseAdminModerationBoundary(this WebApplication app) => app.Use(async (context, next) =>
    {
        var isApi = context.Request.Path.StartsWithSegments(ApiPath);
        var isCircuit = context.Request.Path.StartsWithSegments(CircuitPath);
        var protectedPage = context.GetEndpoint()?.Metadata.GetOrderedMetadata<IAuthorizeData>()
            .Any(data => data.Policy == AdminModerationAccess.Policy) == true;
        if (isApi || protectedPage || isCircuit)
            context.Response.OnStarting(() =>
            {
                context.Response.Headers.CacheControl = "no-store";
                return Task.CompletedTask;
            });

        // WebSocket handshakes do not use CORS. Protect interactive server entry points as well as HTTP.
        if (isCircuit && !IsSameOrigin(context))
        {
            context.Response.StatusCode = 403;
            return;
        }
        await next(context);
    });

    internal static void MapAdminModeration(this WebApplication app)
    {
        var admin = app.MapGroup(ApiPath.Value!).RequireAuthorization(AdminModerationAccess.Policy);
        admin.AddEndpointFilter((context, next) => IsSameOrigin(context.HttpContext)
            ? next(context) : ValueTask.FromResult<object?>(Error(403, "origin_forbidden")));
        admin.MapGet("/antiforgery", (HttpContext http, IAntiforgery antiforgery) =>
        {
            var tokens = antiforgery.GetAndStoreTokens(http);
            return Results.Ok(new { tokens.RequestToken, tokens.HeaderName });
        });
        admin.MapGet("/deleted-content", ReadAsync);
        admin.MapPost("/posts/{id}/restore", (string id, HttpContext http, IAntiforgery af,
            IOptions<AntiforgeryOptions> options, AdminContentRestore restore) =>
            RestoreAsync(ContentDeletionTargetKind.Post, id, http, af, options.Value, restore));
        admin.MapPost("/comments/{id}/restore", (string id, HttpContext http, IAntiforgery af,
            IOptions<AntiforgeryOptions> options, AdminContentRestore restore) =>
            RestoreAsync(ContentDeletionTargetKind.Comment, id, http, af, options.Value, restore));
    }

    private static async Task<IResult> ReadAsync(HttpContext http, AdminDeletedContent content,
        string? kind, string? actor, string? id, int? limit, int? offset)
    {
        var pageSize = limit ?? 25;
        var startAt = offset ?? 0;
        ContentDeletionTargetKind? targetKind = kind?.ToLowerInvariant() switch
        {
            "post" => ContentDeletionTargetKind.Post, "comment" => ContentDeletionTargetKind.Comment, _ => null
        };
        ContentDeletionActorType? actorType = actor?.ToLowerInvariant() switch
        {
            "ai" => ContentDeletionActorType.Ai, "admin" => ContentDeletionActorType.Admin,
            "user" => ContentDeletionActorType.User, _ => null
        };
        if ((kind is not null && targetKind is null) || (actor is not null && actorType is null &&
                !actor.Equals("unknown", StringComparison.OrdinalIgnoreCase)) ||
            (id is not null && (targetKind is null || actor is not null || !AdminDeletedContent.IsValidId(id))) ||
            pageSize is < 1 or > AdminDeletedContent.MaximumLimit || startAt is < 0 or > AdminDeletedContent.MaximumOffset)
            return Error(400, "invalid_deleted_content_query");

        if (id is not null && targetKind is { } historyKind)
        {
            var history = await content.ReadHistoryAsync(http.User, historyKind, id, pageSize, startAt, http.RequestAborted);
            return history is null ? Error(403, "moderation_forbidden") : history.Exists
                ? Results.Ok(history) : Error(404, "target_not_found");
        }
        var page = await content.ReadPageAsync(http.User, targetKind, actorType, actor is not null, pageSize, startAt,
            http.RequestAborted);
        return page is null ? Error(403, "moderation_forbidden") : Results.Ok(page);
    }

    private static async Task<IResult> RestoreAsync(ContentDeletionTargetKind kind, string id, HttpContext http,
        IAntiforgery antiforgery, AntiforgeryOptions options, AdminContentRestore restore)
    {
        if (options.HeaderName is null || !http.Request.Headers.TryGetValue(options.HeaderName, out var csrfHeader) ||
            csrfHeader.Count != 1 || string.IsNullOrWhiteSpace(csrfHeader[0]) || !await antiforgery.IsRequestValidAsync(http))
            return Error(400, "invalid_antiforgery_token");
        if (!http.Request.HasJsonContentType()) return Error(415, "expected_json");
        if (http.Request.ContentLength > RestoreBodyLimit) return Error(413, "restore_request_too_large");
        if (http.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } maxBodySize)
            maxBodySize.MaxRequestBodySize = RestoreBodyLimit;

        RestoreRequest? request;
        try
        {
            request = await http.Request.ReadFromJsonAsync<RestoreRequest>(http.RequestAborted);
        }
        catch (JsonException)
        {
            return Error(400, "invalid_restore_request");
        }
        catch (BadHttpRequestException ex) when (ex.StatusCode == 413)
        {
            return Error(413, "restore_request_too_large");
        }
        if (request is null) return Error(400, "invalid_restore_request");
        var result = await restore.RestoreAsync(http.User, kind, id, request.ExpectedDeletionEventId, http.RequestAborted);
        if (result.RetryAfter is { } delay)
            http.Response.Headers.RetryAfter = Math.Max(1, Math.Ceiling(delay.TotalSeconds)).ToString(CultureInfo.InvariantCulture);
        return result.StatusCode == 204 ? Results.NoContent() : Error(result.StatusCode, result.Code!);
    }

    private static bool IsSameOrigin(HttpContext context)
    {
        var request = context.Request;
        if (request.Headers.TryGetValue("Sec-Fetch-Site", out var fetchSite) &&
            (fetchSite.Count != 1 || fetchSite[0] is not ("same-origin" or "none"))) return false;
        if (!request.Headers.TryGetValue("Origin", out var origin)) return true;
        if (origin.Count != 1 || !Uri.TryCreate(origin[0], UriKind.Absolute, out var supplied) ||
            supplied.AbsolutePath != "/" || supplied.Query.Length != 0 || supplied.Fragment.Length != 0 ||
            supplied.UserInfo.Length != 0) return false;
        var trustedOrigin = context.RequestServices.GetRequiredService<IConfiguration>()["AdminModeration:PublicOrigin"];
        return Uri.TryCreate(trustedOrigin ?? $"{request.Scheme}://{request.Host}", UriKind.Absolute, out var expected) &&
            supplied.Scheme == expected.Scheme && supplied.IdnHost == expected.IdnHost && supplied.Port == expected.Port;
    }

    private static Task SetStatus(HttpResponse response, int statusCode)
    {
        response.StatusCode = statusCode;
        return Task.CompletedTask;
    }

    private static IResult Error(int status, string code) => Results.Json(new { code }, statusCode: status);

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed record RestoreRequest(Guid ExpectedDeletionEventId);
}
