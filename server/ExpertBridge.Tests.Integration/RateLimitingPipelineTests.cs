using System.Security.Claims;
using System.Text.Encodings.Web;
using ExpertBridge.Api.Extensions;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Extensions.CORS;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace ExpertBridge.Tests.Integration;

/// <summary>
///     The API's request gates (CORS, authentication, rate limiter, authorization) in the production order, over real
///     HTTP (#482).
/// </summary>
public sealed class RateLimitingPipelineTests : IAsyncLifetime, IDisposable
{
    private const string Origin = "https://expertbridge-web.aladawy.duckdns.org";
    private const int WindowSeconds = 30;
    private WebApplication _app = null!;
    private HttpClient _client = null!;

    public async Task InitializeAsync() => (_app, _client) = await StartAsync(WindowSeconds);

    public async Task DisposeAsync() => await _app.DisposeAsync();

    public void Dispose() => _client.Dispose();

    private static async Task<(WebApplication App, HttpClient Client)> StartAsync(int windowSeconds)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Configuration["RateLimit:PermitLimit"] = "1";
        builder.Configuration["RateLimit:QueueLimit"] = "0";
        builder.Configuration["RateLimit:Window"] = windowSeconds.ToString(System.Globalization.CultureInfo.InvariantCulture);
        builder.AddCors();
        builder.AddRateLimiting();
        builder.Services.AddAuthentication(TestSubjectHandler.SchemeName)
            .AddScheme<AuthenticationSchemeOptions, TestSubjectHandler>(TestSubjectHandler.SchemeName, null);
        builder.Services.AddAuthorization();

        var app = builder.Build();
        app.UseRouting();
        app.UseApiRequestGates();
        app.MapGet("/ping", () => "pong");
        await app.StartAsync();
        return (app, new HttpClient { BaseAddress = new Uri(app.Urls.Single()) });
    }

    /// <summary>A private-range client address for one test's anonymous budget (built from bytes, not a literal).</summary>
    private static string TestAddress(byte last) => new System.Net.IPAddress([10, 0, 0, last]).ToString();

    [Fact]
    public async Task RetryAfter_IsTheTimeLeftInTheWindow_NotAWholeWindow()
    {
        const int window = 3;
        var (app, client) = await StartAsync(window);
        try
        {
            using var first = new HttpRequestMessage(HttpMethod.Get, "/ping");
            first.Headers.Add("X-Forwarded-Test-Ip", TestAddress(13));
            (await client.SendAsync(first)).StatusCode.ShouldBe(System.Net.HttpStatusCode.OK);

            await Task.Delay(TimeSpan.FromSeconds(2.2));
            using var late = new HttpRequestMessage(HttpMethod.Get, "/ping");
            late.Headers.Add("X-Forwarded-Test-Ip", TestAddress(13));
            var rejected = await client.SendAsync(late);

            rejected.StatusCode.ShouldBe(System.Net.HttpStatusCode.TooManyRequests);
            rejected.Headers.GetValues("Retry-After").Single().ShouldBe("1");
        }
        finally
        {
            client.Dispose();
            await app.DisposeAsync();
        }
    }

    [Fact]
    public async Task RejectedCrossOriginRequest_Is429WithCorsHeadersAndAReadableRetryAfterWithinTheWindow()
    {
        (await SendAsync(HttpMethod.Get, TestAddress(11))).StatusCode.ShouldBe(System.Net.HttpStatusCode.OK);

        var rejected = await SendAsync(HttpMethod.Get, TestAddress(11));

        rejected.StatusCode.ShouldBe(System.Net.HttpStatusCode.TooManyRequests);
        rejected.Headers.GetValues("Access-Control-Allow-Origin").Single().ShouldBe(Origin);
        rejected.Headers.GetValues("Access-Control-Expose-Headers").Single()
            .Split(',', StringSplitOptions.TrimEntries).ShouldContain("Retry-After");
        var retryAfter = int.Parse(rejected.Headers.GetValues("Retry-After").Single(),
            System.Globalization.CultureInfo.InvariantCulture);
        retryAfter.ShouldBeInRange(1, WindowSeconds);
    }

    [Fact]
    public async Task Preflight_IsAnsweredEvenWhenTheCallersBudgetIsSpent()
    {
        (await SendAsync(HttpMethod.Get, TestAddress(12))).StatusCode.ShouldBe(System.Net.HttpStatusCode.OK);
        (await SendAsync(HttpMethod.Get, TestAddress(12))).StatusCode.ShouldBe(System.Net.HttpStatusCode.TooManyRequests);

        using var preflight = new HttpRequestMessage(HttpMethod.Options, "/ping");
        preflight.Headers.Add("Origin", Origin);
        preflight.Headers.Add("Access-Control-Request-Method", "GET");
        preflight.Headers.Add("Access-Control-Request-Headers", "authorization");
        preflight.Headers.Add("X-Forwarded-Test-Ip", TestAddress(12));
        var response = await _client.SendAsync(preflight);

        response.StatusCode.ShouldBe(System.Net.HttpStatusCode.NoContent);
        response.Headers.GetValues("Access-Control-Allow-Origin").Single().ShouldBe(Origin);
    }

    [Fact]
    public async Task SignedInUsersBehindOneAddress_GetSeparateBudgets()
    {
        (await SendAsync(HttpMethod.Get, subject: "firebase-user-1")).StatusCode.ShouldBe(System.Net.HttpStatusCode.OK);
        (await SendAsync(HttpMethod.Get, subject: "firebase-user-1")).StatusCode
            .ShouldBe(System.Net.HttpStatusCode.TooManyRequests);

        (await SendAsync(HttpMethod.Get, subject: "firebase-user-2")).StatusCode.ShouldBe(System.Net.HttpStatusCode.OK);
    }

    private async Task<HttpResponseMessage> SendAsync(HttpMethod method, string? fakeIp = null, string? subject = null)
    {
        using var request = new HttpRequestMessage(method, "/ping");
        request.Headers.Add("Origin", Origin);
        if (fakeIp != null)
            request.Headers.Add("X-Forwarded-Test-Ip", fakeIp);
        if (subject != null)
            request.Headers.Add(TestSubjectHandler.Header, subject);
        return await _client.SendAsync(request);
    }

    /// <summary>
    ///     Authenticates a request as a verified Firebase identity when it carries a test subject header. Every test
    ///     request comes from 127.0.0.1, so anonymous tests separate their budgets through
    ///     <c>X-Forwarded-Test-Ip</c>, which this handler copies into the connection's remote address.
    /// </summary>
    private sealed class TestSubjectHandler(
        IOptionsMonitor<AuthenticationSchemeOptions> options,
        ILoggerFactory logger,
        UrlEncoder encoder) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        public const string SchemeName = "TestSubject";
        public const string Header = "X-Test-Subject";

        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            if (Request.Headers.TryGetValue("X-Forwarded-Test-Ip", out var ip))
                Context.Connection.RemoteIpAddress = System.Net.IPAddress.Parse(ip.ToString());

            if (!Request.Headers.TryGetValue(Header, out var subject))
                return Task.FromResult(AuthenticateResult.NoResult());

            var bearer = new ClaimsIdentity([new Claim(ClaimTypes.Name, "same-display-name")], SchemeName);
            var identity = new VerifiedFirebaseIdentity(bearer, "https://securetoken.google.com/test", subject!,
                subject + "@test.io", true);
            return Task.FromResult(AuthenticateResult.Success(
                new AuthenticationTicket(new ClaimsPrincipal(identity), SchemeName)));
        }
    }
}
