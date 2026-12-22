using System.Globalization;
using System.Security.Claims;
using System.Threading.RateLimiting;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Application.Settings;
using ExpertBridge.Extensions.CORS;

namespace ExpertBridge.Api.Extensions;

/// <summary>
///     Provides extension methods for configuring rate limiting in an application.
/// </summary>
internal static class RateLimiting
{
    /// <summary>
    ///     Adds the global fixed-window rate limiter: signed-in callers get a budget per Firebase identity, anonymous
    ///     callers one per client address.
    /// </summary>
    /// <param name="builder">
    ///     The application builder to configure rate limiting for.
    /// </param>
    /// <returns>
    ///     The updated service collection with rate limiting configured.
    /// </returns>
    /// <remarks>
    ///     The limiter must run after authentication (see <see cref="UseApiRequestGates" />), or every caller is
    ///     anonymous when the partition is chosen.
    /// </remarks>
    public static WebApplicationBuilder AddRateLimiting(this WebApplicationBuilder builder)
    {
        var rateLimitOptions = new RateLimitOptions();
        builder.Configuration.GetSection(RateLimitOptions.SectionName).Bind(rateLimitOptions);
        var window = TimeSpan.FromSeconds(rateLimitOptions.Window);

        builder.Services.AddRateLimiter(options =>
        {
            options.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(httpContext =>
                RateLimitPartition.GetFixedWindowLimiter(
                    PartitionKey(httpContext),
                    partition => new FixedWindowRateLimiterOptions
                    {
                        AutoReplenishment = true,
                        QueueProcessingOrder = QueueProcessingOrder.OldestFirst,
                        PermitLimit = rateLimitOptions.PermitLimit,
                        QueueLimit = rateLimitOptions.QueueLimit,
                        Window = window
                    }));

            options.OnRejected = async (context, cancellationToken) =>
            {
                context.HttpContext.Response.StatusCode = StatusCodes.Status429TooManyRequests;
                context.HttpContext.Response.Headers.RetryAfter =
                    RetryAfterSeconds(context.Lease, window).ToString(CultureInfo.InvariantCulture);

                await context.HttpContext.Response.WriteAsync("Rate limit exceeded. Please try again later.",
                    cancellationToken);
            };
        });

        return builder;
    }

    /// <summary>
    ///     Adds CORS, authentication, the rate limiter and authorization, in that order.
    /// </summary>
    /// <param name="app">The application to configure.</param>
    /// <returns>The same application.</returns>
    /// <remarks>
    ///     CORS runs first so that a request the limiter rejects still carries the CORS headers (a browser can then
    ///     read the 429 and its <c>Retry-After</c>), and so that preflight requests are answered without spending the
    ///     caller's budget. Authentication runs before the limiter so that signed-in callers are partitioned by
    ///     their Firebase identity.
    /// </remarks>
    public static WebApplication UseApiRequestGates(this WebApplication app)
    {
        app.UseCors(CorsPolicyNames.SignalRClients);
        app.UseAuthentication();
        app.UseRateLimiter();
        app.UseAuthorization();
        return app;
    }

    /// <summary>
    ///     The rate-limit partition of a request: the verified Firebase identity (issuer and subject) when signed in,
    ///     otherwise the client address.
    /// </summary>
    /// <param name="httpContext">The request.</param>
    /// <returns>The partition key.</returns>
    internal static string PartitionKey(HttpContext httpContext)
    {
        var identity = VerifiedFirebaseIdentity.FromPrincipal(httpContext.User);
        if (identity != null)
            return $"user:{identity.FirebaseIssuer}|{identity.FirebaseSubject}";

        var subject = httpContext.User.Identity?.IsAuthenticated == true
            ? httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier)
            : null;
        return subject != null
            ? $"user:{subject}"
            : $"ip:{httpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown"}";
    }

    /// <summary>
    ///     Whole seconds until the rejected caller's window replenishes: the limiter's own estimate, or the full
    ///     window when it gives none. Never less than 1 or more than the window.
    /// </summary>
    /// <param name="lease">The rejected lease.</param>
    /// <param name="window">The configured window.</param>
    /// <returns>The <c>Retry-After</c> value in seconds.</returns>
    internal static int RetryAfterSeconds(RateLimitLease lease, TimeSpan window)
    {
        var windowSeconds = Math.Max(1, (int)Math.Ceiling(window.TotalSeconds));
        if (!lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter))
            return windowSeconds;
        return Math.Clamp((int)Math.Ceiling(retryAfter.TotalSeconds), 1, windowSeconds);
    }
}
