using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Json;
using System.Text.RegularExpressions;
using ExpertBridge.Admin.Components;
using ExpertBridge.Admin.Services;
using ExpertBridge.Application.Services;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Media.PostMedia;
using ExpertBridge.Core.Entities.ModerationReports;
using ExpertBridge.Core.Entities.JobPostings;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Web;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Npgsql;
using Testcontainers.PostgreSql;
using AdminAccount = ExpertBridge.Admin.Database.Admin;

namespace ExpertBridge.Tests.Integration;

[Collection(PostgresTestGroup.Name)]
public sealed class AdminModerationHostTests(PostgresFixture database)
{
    [Fact]
    public async Task ConfiguredRestoreChecksExactS3MetadataAndCanRetryWithoutLeakingTheKey()
    {
        const string key = "media/Private + photo%2F.jpg";
        var s3 = new FakeModerationS3 { Respond = _ => Task.FromResult(FakeModerationS3.Response(HttpStatusCode.Forbidden)) };
        using var host = new AdminHost(database.ConnectionString, s3: s3);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        var account = await LoginAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client);
        host.Set("ApprovedAdminIds:0", account.Id);
        var token = await AntiforgeryAsync(client);
        var (post, _) = await SeedAsync();
        await using (var seed = database.CreateContext())
        {
            seed.Add(new PostMedia { PostId = post, Key = key, Name = "photo", Type = "image/jpeg" });
            await seed.SaveChangesAsync();
        }
        var hide = await HideAsync(services, ContentDeletionTargetKind.Post, post,
            TrustedModerationActor.FromAuthorizedAdmin(account.Id));
        var path = $"/api/admin/posts/{post}/restore";
        using var unverified = await RestoreAsync(client, path, hide, token);
        await AssertCodeAsync(unverified, HttpStatusCode.ServiceUnavailable, "restore_disabled");
        Assert.Equal(0, s3.ClientsBuilt);

        host.EnableRestore();
        using var unavailable = await RestoreAsync(client, path, hide, token);
        await AssertCodeAsync(unavailable, HttpStatusCode.Conflict, "media_unavailable");
        Assert.DoesNotContain("Private", await unavailable.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        await using (var verify = database.CreateContext())
        {
            Assert.Equal(hide, await verify.Posts.IgnoreQueryFilters().Where(p => p.Id == post)
                .Select(p => p.CurrentDeletionEventId).SingleAsync());
            Assert.False(await verify.ContentDeletionAuditEvents.AnyAsync(e => e.RestoresDeletionEventId == hide));
        }

        s3.Respond = _ => Task.FromResult(FakeModerationS3.Response(HttpStatusCode.OK, etag: true));
        using var restored = await RestoreAsync(client, path, hide, token);
        Assert.Equal(HttpStatusCode.NoContent, restored.StatusCode);
        Assert.Equal(1, s3.ClientsBuilt);
        Assert.Equal(2, s3.Requests.Count);
        Assert.All(s3.Requests, request => Assert.Equal(
            (HttpMethod.Head, $"{FakeModerationS3.Bucket}.s3.us-east-1.amazonaws.com", "/media/Private%20%2B%20photo%252F.jpg", FakeModerationS3.Owner), request));
        await using var reloaded = database.CreateContext();
        Assert.True(await reloaded.Posts.AnyAsync(p => p.Id == post));
        Assert.True(await reloaded.ContentDeletionAuditEvents.AnyAsync(e => e.RestoresDeletionEventId == hide));
    }

    [Fact]
    public async Task ProductionCannotServeWithoutContentMigrationHistory()
    {
        var connection = await CreateEmptyDatabaseAsync();
        using var host = new AdminHost(connection.ConnectionString, environment: Environments.Production);

        var exception = Assert.Throws<InvalidOperationException>(() => CreateClient(host));

        Assert.Contains("Content schema is not ready", exception.Message, StringComparison.Ordinal);
        Assert.Contains("__EFMigrationsHistory", exception.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(connection.Password!, exception.ToString(), StringComparison.Ordinal);
        Assert.False(await IdentityExistsAsync(connection.ConnectionString));
    }

    [Fact]
    public async Task ProductionServesWithReadOnlyContentAndStillMigratesTheSeparateIdentityDatabase()
    {
        var identity = await CreateEmptyDatabaseAsync();
        var content = new NpgsqlConnectionStringBuilder(database.ConnectionString)
        {
            Options = "-c default_transaction_read_only=on"
        };
        using var host = new AdminHost(content.ConnectionString, environment: Environments.Production,
            adminConnectionString: identity.ConnectionString);
        using var client = CreateClient(host);
        using var response = await client.GetAsync(new Uri("/api/admin/deleted-content", UriKind.Relative));

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.True(await IdentityExistsAsync(identity.ConnectionString));
    }

    private async Task<NpgsqlConnectionStringBuilder> CreateEmptyDatabaseAsync()
    {
        var emptyDatabase = $"content_readiness_{Guid.NewGuid():N}";
        await using var db = database.CreateContext();
        await db.Database.ExecuteSqlRawAsync($"CREATE DATABASE {emptyDatabase}");
        return new NpgsqlConnectionStringBuilder(database.ConnectionString) { Database = emptyDatabase };
    }

    private static async Task<bool> IdentityExistsAsync(string connectionString)
    {
        await using var inspect = new NpgsqlConnection(connectionString);
        await inspect.OpenAsync();
        await using var query = new NpgsqlCommand("SELECT to_regclass('public.\"AspNetUsers\"') IS NOT NULL", inspect);
        return (bool)(await query.ExecuteScalarAsync())!;
    }

    [Theory]
    [InlineData("GET", "/api/admin/deleted-content", HttpStatusCode.Unauthorized)]
    [InlineData("POST", "/api/admin/posts/missing/restore", HttpStatusCode.Unauthorized)]
    [InlineData("POST", "/api/admin/comments/missing/restore", HttpStatusCode.Unauthorized)]
    [InlineData("GET", "/deleted-posts", HttpStatusCode.Redirect)]
    [InlineData("GET", "/deleted-comments", HttpStatusCode.Redirect)]
    [InlineData("GET", "/moderation-reports", HttpStatusCode.Redirect)]
    [InlineData("GET", "/moderation-reports/missing", HttpStatusCode.Redirect)]
    [InlineData("GET", "/deleted-job-posts", HttpStatusCode.Redirect)]
    [InlineData("GET", "/deleted-profiles", HttpStatusCode.Redirect)]
    public async Task AnonymousRequestsCannotReachModeration(string method, string path, HttpStatusCode expected)
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var request = new HttpRequestMessage(new HttpMethod(method), path);
        using var response = await client.SendAsync(request);
        Assert.Equal(expected, response.StatusCode);
        if (expected == HttpStatusCode.Unauthorized)
        {
            Assert.Null(response.Headers.Location);
            Assert.True(response.Headers.CacheControl?.NoStore);
        }
    }

    [Theory]
    [InlineData(null, null, null, HttpStatusCode.OK)]
    [InlineData("https://admin.example.test", "same-origin", null, HttpStatusCode.OK)]
    [InlineData("https://evil.example.test", null, null, HttpStatusCode.Forbidden)]
    [InlineData("http://admin.example.test", null, null, HttpStatusCode.Forbidden)]
    [InlineData("https://admin.example.test:8443", null, null, HttpStatusCode.Forbidden)]
    [InlineData("https://admin.example.test", "cross-site", null, HttpStatusCode.Forbidden)]
    [InlineData(null, "same-site", null, HttpStatusCode.Forbidden)]
    [InlineData("null", null, null, HttpStatusCode.Forbidden)]
    // Forwarded headers are not trusted by the Admin host, so they cannot make a foreign origin match.
    [InlineData("https://evil.example.test", null, "evil.example.test", HttpStatusCode.Forbidden)]
    public async Task CircuitNegotiationRequiresTheSameOriginEvenWithAValidCookie(string? origin, string? fetchSite,
        string? forwardedHost, HttpStatusCode expected)
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        await LoginAsync(scope.ServiceProvider.GetRequiredService<UserManager<AdminAccount>>(), client);
        using var response = await NegotiateCircuitAsync(client, origin, fetchSite, forwardedHost);
        Assert.Equal(expected, response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        if (expected == HttpStatusCode.OK)
            Assert.Contains("connectionToken", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task CircuitUsesTheConfiguredPublicOriginInsteadOfTheBackendHost()
    {
        using var host = new AdminHost(database.ConnectionString);
        host.Set("PublicOrigin", "https://moderation.example.test");
        using var client = CreateClient(host);
        using var proxied = await NegotiateCircuitAsync(client, "https://moderation.example.test", "same-origin", null);
        Assert.Equal(HttpStatusCode.OK, proxied.StatusCode);
        using var backendHost = await NegotiateCircuitAsync(client, "https://admin.example.test", null, null);
        Assert.Equal(HttpStatusCode.Forbidden, backendHost.StatusCode);
        using var spoofed = await NegotiateCircuitAsync(client, "https://evil.example.test", null, "moderation.example.test");
        Assert.Equal(HttpStatusCode.Forbidden, spoofed.StatusCode);
    }

    [Fact]
    public async Task CircuitWebSocketUpgradeRejectsAForeignOriginBeforeTheHandshake()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var (_, cookie) = await LoginWithCookieAsync(scope.ServiceProvider.GetRequiredService<UserManager<AdminAccount>>(), client);

        async Task<string> TokenAsync()
        {
            using var negotiate = await NegotiateCircuitAsync(client, null, null, null);
            Assert.Equal(HttpStatusCode.OK, negotiate.StatusCode);
            using var json = JsonDocument.Parse(await negotiate.Content.ReadAsStringAsync());
            return json.RootElement.GetProperty("connectionToken").GetString()!;
        }
        Task<System.Net.WebSockets.WebSocket> ConnectAsync(string origin, string token)
        {
            var sockets = host.Server.CreateWebSocketClient();
            sockets.ConfigureRequest = request =>
            {
                request.Headers.Origin = origin;
                request.Headers.Cookie = cookie;
            };
            return sockets.ConnectAsync(new Uri($"wss://admin.example.test/_blazor?id={Uri.EscapeDataString(token)}"),
                CancellationToken.None);
        }

        var foreign = await Assert.ThrowsAsync<InvalidOperationException>(() => ConnectAsync("https://evil.example.test", "unused"));
        Assert.Contains("403", foreign.Message, StringComparison.Ordinal);
        using var socket = await ConnectAsync("https://admin.example.test", await TokenAsync());
        Assert.Equal(System.Net.WebSockets.WebSocketState.Open, socket.State);
    }

    private static async Task<HttpResponseMessage> NegotiateCircuitAsync(HttpClient client, string? origin, string? fetchSite,
        string? forwardedHost)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/_blazor/negotiate?negotiateVersion=1")
        {
            Content = new StringContent("")
        };
        if (origin is not null) request.Headers.Add("Origin", origin);
        if (fetchSite is not null) request.Headers.Add("Sec-Fetch-Site", fetchSite);
        if (forwardedHost is not null)
        {
            request.Headers.Add("X-Forwarded-Host", forwardedHost);
            request.Headers.Add("X-Forwarded-Proto", "https");
        }
        return await client.SendAsync(request);
    }

    [Theory]
    [InlineData("/")]
    [InlineData("/dashboard/content")]
    [InlineData("/dashboard/tags")]
    [InlineData("/posts")]
    [InlineData("/comments")]
    [InlineData("/job-posts")]
    [InlineData("/post-tags")]
    [InlineData("/user-profiles")]
    public async Task AnonymousRequestsToOrdinaryAdminPagesRedirectToLogin(string path)
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var response = await client.GetAsync(new Uri(path, UriKind.Relative));
        Assert.Equal(HttpStatusCode.Redirect, response.StatusCode);
        Assert.StartsWith("https://admin.example.test/Account/Login", response.Headers.Location?.ToString(), StringComparison.Ordinal);
    }

    private static readonly string[] DashboardPages =
        ["/", "/dashboard/content", "/dashboard/tags", "/posts", "/comments", "/job-posts", "/post-tags", "/user-profiles"];

    [Fact]
    public async Task AccountPagesStayAnonymousAndEveryDashboardPageRequiresTheOperatorGrant()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        foreach (var path in new[] { "/Account/Login", "/Account/ForgotPassword", "/Error" })
        {
            using var anonymous = await client.GetAsync(new Uri(path, UriKind.Relative));
            Assert.Equal(HttpStatusCode.OK, anonymous.StatusCode);
        }

        using var scope = host.Services.CreateScope();
        // A confirmed, signed-in Identity account is account state only: it is not dashboard permission.
        var account = await LoginAsync(scope.ServiceProvider.GetRequiredService<UserManager<AdminAccount>>(), client);
        foreach (var path in DashboardPages.Append("/moderation-reports"))
        {
            using var denied = await client.GetAsync(new Uri(path, UriKind.Relative));
            Assert.Equal(HttpStatusCode.Redirect, denied.StatusCode);
            Assert.Contains("/Account/AccessDenied", denied.Headers.Location?.ToString(), StringComparison.Ordinal);
            Assert.True(denied.Headers.CacheControl?.NoStore);
        }

        host.Set("ApprovedAdminIds:0", account.Id);
        foreach (var path in DashboardPages)
        {
            using var page = await client.GetAsync(new Uri(path, UriKind.Relative));
            Assert.Equal(HttpStatusCode.OK, page.StatusCode);
            Assert.True(page.Headers.CacheControl?.NoStore);
        }

        host.Set("ApprovedAdminIds:0", "");
        using var revoked = await client.GetAsync(new Uri("/user-profiles", UriKind.Relative));
        Assert.Equal(HttpStatusCode.Redirect, revoked.StatusCode);
        Assert.Contains("/Account/AccessDenied", revoked.Headers.Location?.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task SelfRegistrationIsDisabledByDefaultAndCreatesNoAccount()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        var login = await client.GetStringAsync(new Uri("/Account/Login", UriKind.Relative));
        Assert.DoesNotContain("Account/Register", login, StringComparison.OrdinalIgnoreCase);

        using var page = await client.GetAsync(new Uri("/Account/Register", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, page.StatusCode); // A "registration disabled" page, not a form.
        var html = await page.Content.ReadAsStringAsync();
        Assert.Contains("Ask an operator", html, StringComparison.Ordinal);
        Assert.DoesNotContain("Input.Password", html, StringComparison.Ordinal);

        var email = $"{Guid.NewGuid():N}@example.test";
        using var post = await PostRegisterAsync(client, login, email);
        Assert.NotEqual(HttpStatusCode.Redirect, post.StatusCode);
        using var scope = host.Services.CreateScope();
        Assert.Null(await scope.ServiceProvider.GetRequiredService<UserManager<AdminAccount>>().FindByEmailAsync(email));
    }

    [Fact]
    public async Task ExplicitlyEnabledRegistrationNeverRendersASelfConfirmationLink()
    {
        using var host = new AdminHost(database.ConnectionString);
        host.SetSetting("AdminIdentity:AllowSelfRegistration", "true");
        using var client = CreateClient(host);
        var form = await client.GetStringAsync(new Uri("/Account/Register", UriKind.Relative));
        Assert.Contains("Input.Password", form, StringComparison.Ordinal);

        var email = $"{Guid.NewGuid():N}@example.test";
        using var post = await PostRegisterAsync(client, form, email);
        Assert.Equal(HttpStatusCode.Redirect, post.StatusCode);
        Assert.Contains("/Account/RegisterConfirmation", post.Headers.Location?.ToString(), StringComparison.Ordinal);
        using var scope = host.Services.CreateScope();
        var created = await scope.ServiceProvider.GetRequiredService<UserManager<AdminAccount>>().FindByEmailAsync(email);
        Assert.NotNull(created);
        Assert.False(created.EmailConfirmed);

        // Unknown and existing unconfirmed addresses render the same operator instruction and no confirmation link.
        foreach (var address in new[] { email, $"{Guid.NewGuid():N}@example.test" })
        {
            using var confirmation = await client.GetAsync(new Uri(
                $"/Account/RegisterConfirmation?email={Uri.EscapeDataString(address)}", UriKind.Relative));
            Assert.Equal(HttpStatusCode.OK, confirmation.StatusCode);
            var html = await confirmation.Content.ReadAsStringAsync();
            Assert.DoesNotContain("ConfirmEmail", html, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("code=", html, StringComparison.Ordinal);
            Assert.Contains("Ask an operator", html, StringComparison.Ordinal);
        }
    }

    private static async Task<HttpResponseMessage> PostRegisterAsync(HttpClient client, string pageWithToken, string email)
    {
        var csrf = Regex.Match(pageWithToken, "name=\"__RequestVerificationToken\"[^>]+value=\"([^\"]+)\"",
            RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1));
        Assert.True(csrf.Success);
        var password = $"{Guid.NewGuid():N}Aa9!";
        using var content = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["_handler"] = "register", ["__RequestVerificationToken"] = WebUtility.HtmlDecode(csrf.Groups[1].Value),
            ["Input.Email"] = email, ["Input.Password"] = password, ["Input.ConfirmPassword"] = password
        });
        return await client.PostAsync(new Uri("/Account/Register", UriKind.Relative), content);
    }

    [Fact]
    public async Task TagMutationsAndProfileReadsRecheckTheGrantForARetainedPrincipal()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        var (account, principal) = await LoginModeratorAsync(host, client, services);
        var (post, _) = await SeedAsync();
        var keep = $"tag-{Guid.NewGuid():N}";
        var remove = $"tag-{Guid.NewGuid():N}";
        string profile;
        await using (var seed = database.CreateContext())
        {
            seed.AddRange(new ExpertBridge.Core.Entities.Tags.Tag { Id = keep, EnglishName = keep, Description = "d" },
                new ExpertBridge.Core.Entities.Tags.Tag { Id = remove, EnglishName = remove, Description = "d" });
            await seed.SaveChangesAsync();
            seed.Add(new ExpertBridge.Core.Entities.ManyToManyRelationships.PostTags.PostTag { PostId = post, TagId = remove });
            await seed.SaveChangesAsync();
            profile = await seed.Posts.Where(p => p.Id == post).Select(p => p.AuthorId).SingleAsync();
        }

        var tags = services.GetRequiredService<AdminTagManagement>();
        var profiles = services.GetRequiredService<AdminUserProfiles>();
        Assert.Contains(await profiles.ReadAsync(principal) ?? [], p => p.Id == profile);

        host.Set("ApprovedAdminIds:0", ""); // Revoked while the circuit keeps the same principal.
        Assert.Equal(AdminTagResult.Denied, await tags.DeleteAsync(principal, remove));
        Assert.Equal(AdminTagResult.Denied, await tags.UpdateAsync(principal, keep, "renamed", null, null));
        Assert.Null(await profiles.ReadAsync(principal));
        await using (var verify = database.CreateContext())
        {
            Assert.True(await verify.Tags.AnyAsync(t => t.Id == remove));
            Assert.Equal(keep, await verify.Tags.Where(t => t.Id == keep).Select(t => t.EnglishName).SingleAsync());
        }

        host.Set("ApprovedAdminIds:0", account.Id);
        Assert.Equal(AdminTagResult.Done, await tags.UpdateAsync(principal, keep, " renamed ", " ", null));
        Assert.Equal(AdminTagResult.Done, await tags.DeleteAsync(principal, remove));
        Assert.Equal(AdminTagResult.NotFound, await tags.DeleteAsync(principal, remove));
        await using var reloaded = database.CreateContext();
        Assert.False(await reloaded.Tags.AnyAsync(t => t.Id == remove));
        Assert.False(await reloaded.PostTags.AnyAsync(t => t.TagId == remove));
        Assert.Equal("renamed", await reloaded.Tags.Where(t => t.Id == keep).Select(t => t.EnglishName).SingleAsync());
    }

    [Fact]
    public async Task OrdinaryPostsPageListsOnlyEffectivelyPublicPostsNewestFirst()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        host.Set("ApprovedAdminIds:0", (await LoginAsync(scope.ServiceProvider.GetRequiredService<UserManager<AdminAccount>>(), client)).Id);
        var (visible, _) = await SeedAsync();
        var (banned, _) = await SeedAsync();
        var marker = Guid.NewGuid().ToString("N");
        await using (var db = database.CreateContext())
        {
            var future = DateTime.UtcNow.AddYears(10); // Ahead of every other fixture in the shared database.
            Assert.Equal(1, await db.Posts.Where(p => p.Id == visible).ExecuteUpdateAsync(s => s
                .SetProperty(p => p.Title, $"public-{marker}").SetProperty(p => p.CreatedAt, future)));
            Assert.Equal(1, await db.Posts.Where(p => p.Id == banned).ExecuteUpdateAsync(s => s
                .SetProperty(p => p.Title, $"banned-{marker}").SetProperty(p => p.CreatedAt, future.AddMinutes(1))));
            var author = await db.Posts.Where(p => p.Id == banned).Select(p => p.AuthorId).SingleAsync();
            Assert.Equal(1, await db.Profiles.Where(p => p.Id == author).ExecuteUpdateAsync(s => s.SetProperty(p => p.IsBanned, true)));
        }

        var html = await client.GetStringAsync(new Uri("/posts", UriKind.Relative));
        Assert.Contains($"public-{marker}", html, StringComparison.Ordinal);
        Assert.DoesNotContain($"banned-{marker}", html, StringComparison.Ordinal);
    }

    [Fact]
    public async Task RealIdentityCookieRequiresCurrentGrantAndSecurityStamp()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<AdminAccount>>();
        var account = await LoginAsync(users, client);
        host.Set("ApprovedAdminIds:0", account.Email); // Email cannot grant the permission.
        using var denied = await client.GetAsync("/api/admin/deleted-content");
        Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
        Assert.Null(denied.Headers.Location);
        using var deniedPost = await RestoreAsync(client, "/api/admin/posts/missing/restore", Guid.NewGuid());
        Assert.Equal(HttpStatusCode.Forbidden, deniedPost.StatusCode);
        host.Set("ApprovedAdminIds:0", account.Id);
        using var granted = await client.GetAsync("/api/admin/deleted-content");
        Assert.Equal(HttpStatusCode.OK, granted.StatusCode);
        var token = await AntiforgeryAsync(client);
        host.Set("ApprovedAdminIds:0", "");
        using var revoked = await client.GetAsync("/api/admin/deleted-content");
        Assert.Equal(HttpStatusCode.Forbidden, revoked.StatusCode);
        using var revokedPost = await RestoreAsync(client, "/api/admin/comments/missing/restore", Guid.NewGuid(), token);
        Assert.Equal(HttpStatusCode.Forbidden, revokedPost.StatusCode);
        host.Set("ApprovedAdminIds:0", account.Id);
        Assert.True((await users.UpdateSecurityStampAsync(account)).Succeeded);
        using var stale = await client.GetAsync("/api/admin/deleted-content");
        Assert.Equal(HttpStatusCode.Forbidden, stale.StatusCode);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task ExactRestoreIsAntiforgeryProtectedIdempotentAndAudited(ContentDeletionTargetKind kind)
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        var account = await LoginAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client);
        host.Set("ApprovedAdminIds:0", account.Id);
        var token = await AntiforgeryAsync(client);
        var (post, comment) = await SeedAsync();
        var (id, segment) = kind == ContentDeletionTargetKind.Post ? (post, "posts") : (comment, "comments");
        var path = $"/api/admin/{segment}/{id}/restore";
        var actor = kind == ContentDeletionTargetKind.Post ? TrustedModerationActor.FromAuthorizedAdmin(account.Id)
            : TrustedModerationActor.FromConfiguredAi("test-ai");
        var hide = await HideAsync(services, kind, id, actor);
        await using var decoyDb = database.CreateContext();
        var author = await decoyDb.Posts.IgnoreQueryFilters().Where(p => p.Id == post).Select(p => p.AuthorId).SingleAsync();
        var unlinkedReport = new ModerationReport { ContentId = id,
            ContentType = kind == ContentDeletionTargetKind.Post ? ContentTypes.Post : ContentTypes.Comment,
            AuthorId = author, Reason = "test-policy", ReportedBy = ReportedBy.Ai, IsNegative = true };
        decoyDb.ModerationReports.Add(unlinkedReport);
        await decoyDb.SaveChangesAsync();
        using var disabled = await RestoreAsync(client, path, hide, token);
        await AssertCodeAsync(disabled, HttpStatusCode.ServiceUnavailable, "restore_disabled");
        host.EnableRestore();
        using var missingCsrf = await RestoreAsync(client, path, hide);
        Assert.Equal(HttpStatusCode.BadRequest, missingCsrf.StatusCode);
        using var invalidCsrf = await RestoreAsync(client, path, hide, "invalid-token");
        Assert.Equal(HttpStatusCode.BadRequest, invalidCsrf.StatusCode);
        using var foreign = await RestoreAsync(client, path, hide, token, "https://different.example.test");
        Assert.Equal(HttpStatusCode.Forbidden, foreign.StatusCode);
        using var wrong = await RestoreAsync(client, path, Guid.NewGuid(), token);
        await AssertCodeAsync(wrong, HttpStatusCode.Conflict, "stale_deletion");
        using var applied = await RestoreAsync(client, path, hide, token, "https://admin.example.test");
        Assert.Equal(HttpStatusCode.NoContent, applied.StatusCode);
        using var replay = await RestoreAsync(client, path, hide, token);
        Assert.Equal(HttpStatusCode.NoContent, replay.StatusCode);
        await using var verify = database.CreateContext();
        var receipt = await verify.ContentDeletionAuditEvents.AsNoTracking().SingleAsync(e => e.RestoresDeletionEventId == hide);
        Assert.Equal(account.Id, receipt.ActorId);
        Assert.Equal(ContentDeletionActorType.Admin, receipt.ActorType);
        Assert.True(await verify.ModerationTransitionIntents.AnyAsync(x => x.AuditEventId == receipt.Id));
        Assert.True(await verify.ModerationReports.Where(r => r.Id == unlinkedReport.Id)
            .Select(r => r.IsNegative && !r.IsResolved && r.LastModified == unlinkedReport.LastModified).SingleAsync());
        using var history = await client.GetAsync($"/api/admin/deleted-content?kind={kind}&id={id}");
        Assert.Equal(HttpStatusCode.OK, history.StatusCode);
        using var json = JsonDocument.Parse(await history.Content.ReadAsStringAsync());
        Assert.False(json.RootElement.GetProperty("target").GetProperty("isDeleted").GetBoolean());
        Assert.Equal(2, json.RootElement.GetProperty("events").GetArrayLength());
        using var newestEvent = await client.GetAsync($"/api/admin/deleted-content?kind={kind}&id={id}&limit=1");
        using var newestJson = JsonDocument.Parse(await newestEvent.Content.ReadAsStringAsync());
        Assert.Equal(1, newestJson.RootElement.GetProperty("nextOffset").GetInt32());
        var newest = Assert.Single(newestJson.RootElement.GetProperty("events").EnumerateArray());
        Assert.Equal("restore", newest.GetProperty("action").GetString());
        Assert.Equal(hide, newest.GetProperty("restoresDeletionEventId").GetGuid());
        using var olderEvent = await client.GetAsync($"/api/admin/deleted-content?kind={kind}&id={id}&limit=1&offset=1");
        using var olderJson = JsonDocument.Parse(await olderEvent.Content.ReadAsStringAsync());
        Assert.Equal(hide, Assert.Single(olderJson.RootElement.GetProperty("events").EnumerateArray()).GetProperty("id").GetGuid());
        Assert.NotEqual(hide, await HideAsync(services, kind, id, actor));
        using var stale = await RestoreAsync(client, path, hide, token);
        await AssertCodeAsync(stale, HttpStatusCode.Conflict, "stale_deletion");
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task RestoreResolvesOnlyTheReportLinkedToTheExactDeletion(ContentDeletionTargetKind kind)
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        host.Set("ApprovedAdminIds:0", (await LoginAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client)).Id);
        host.EnableRestore();
        var token = await AntiforgeryAsync(client);
        var (post, comment) = await SeedAsync();
        var (id, segment, contentType) = kind == ContentDeletionTargetKind.Post
            ? (post, "posts", ContentTypes.Post) : (comment, "comments", ContentTypes.Comment);
        var (hide, reportId) = await HideWithReportAsync(services, kind, id);
        var path = $"/api/admin/{segment}/{id}/restore";
        await using var db = database.CreateContext();
        var report = await db.ModerationReports.AsNoTracking().SingleAsync(r => r.Id == reportId);
        var decoy = new ModerationReport { ContentId = id, ContentType = contentType, AuthorId = report.AuthorId,
            Reason = report.Reason, ReportedBy = report.ReportedBy, IsNegative = true };
        var wrongKind = new ModerationReport { ContentId = id, ContentType = contentType == ContentTypes.Post ? ContentTypes.Comment : ContentTypes.Post,
            AuthorId = report.AuthorId, Reason = report.Reason, ReportedBy = report.ReportedBy, IsNegative = true };
        db.AddRange(decoy, wrongKind);
        await db.SaveChangesAsync();

        using var stale = await RestoreAsync(client, path, Guid.NewGuid(), token);
        await AssertCodeAsync(stale, HttpStatusCode.Conflict, "stale_deletion");
        Assert.True(await db.ModerationReports.Where(r => r.Id == reportId).Select(r => r.IsNegative && !r.IsResolved).SingleAsync());
        using var restored = await RestoreAsync(client, path, hide, token);
        Assert.Equal(HttpStatusCode.NoContent, restored.StatusCode);
        await using var verify = database.CreateContext();
        var resolved = await verify.ModerationReports.AsNoTracking().SingleAsync(r => r.Id == reportId);
        Assert.True(resolved.IsResolved);
        Assert.False(resolved.IsNegative);
        Assert.NotEqual(report.LastModified, resolved.LastModified);
        Assert.Equal(report.Reason, resolved.Reason);
        Assert.Equal(report.Toxicity, resolved.Toxicity);
        var untouched = await verify.ModerationReports.AsNoTracking().Where(r => r.Id == decoy.Id || r.Id == wrongKind.Id).ToListAsync();
        Assert.Equal(2, untouched.Count);
        Assert.All(untouched, r => { Assert.True(r.IsNegative); Assert.False(r.IsResolved); });
        var receipt = await verify.ContentDeletionAuditEvents.SingleAsync(e => e.RestoresDeletionEventId == hide);
        Assert.True(await verify.ModerationTransitionIntents.AnyAsync(x => x.AuditEventId == receipt.Id));
        using var replay = await RestoreAsync(client, path, hide, token);
        Assert.Equal(HttpStatusCode.NoContent, replay.StatusCode);
        Assert.Equal(resolved.LastModified, await verify.ModerationReports.Where(r => r.Id == reportId)
            .Select(r => r.LastModified).SingleAsync());
    }

    [Fact]
    public async Task VisibilityRestoreKeepsLinkedReportAndNotificationUnchangedWhenAuthorIsBanned()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var scope = host.Services.CreateScope();
        var (post, _) = await SeedAsync();
        var (deletion, reportId) = await HideWithReportAsync(scope.ServiceProvider, ContentDeletionTargetKind.Post, post);
        await using var db = database.CreateContext();
        var original = await db.ModerationReports.AsNoTracking().SingleAsync(r => r.Id == reportId);
        Assert.Equal(1, await db.Profiles.Where(p => p.Id == original.AuthorId)
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.IsBanned, true)));
        var command = scope.ServiceProvider.GetRequiredService<ModerationContentCommand>();
        var result = await command.RestoreAsync(ContentDeletionTargetKind.Post, post, deletion,
            TrustedModerationActor.FromAuthorizedAdmin("visibility-moderator"), "visibility-review", Guid.NewGuid());

        Assert.Equal(ModerationContentStatus.AuthorUnavailable, result.Status);
        Assert.Equal(deletion, await db.Posts.IgnoreQueryFilters().Where(p => p.Id == post && p.IsDeleted)
            .Select(p => p.CurrentDeletionEventId).SingleAsync());
        var unchanged = await db.ModerationReports.AsNoTracking().SingleAsync(r => r.Id == reportId);
        Assert.Equal((original.IsResolved, original.IsNegative, original.LastModified, original.Reason),
            (unchanged.IsResolved, unchanged.IsNegative, unchanged.LastModified, unchanged.Reason));
        var receipts = await db.ContentDeletionAuditEvents.Where(a => a.TargetId == post).Select(a => a.Id).ToListAsync();
        Assert.Equal(deletion, Assert.Single(receipts));
        Assert.True(await db.ModerationTransitionIntents.AnyAsync(i => i.AuditEventId == deletion));
    }

    [Fact]
    public async Task ChangedReportRevisionRollsBackRestoreAuditAndOutbox()
    {
        var gate = new PausingModerationGate();
        using var host = new AdminHost(database.ConnectionString, gate);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        host.Set("ApprovedAdminIds:0", (await LoginAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client)).Id);
        host.EnableRestore();
        var token = await AntiforgeryAsync(client);
        var (post, _) = await SeedAsync();
        var (hide, reportId) = await HideWithReportAsync(services, ContentDeletionTargetKind.Post, post);
        var path = $"/api/admin/posts/{post}/restore";
        var attempt = RestoreAsync(client, path, hide, token);
        try
        {
            await gate.Entered.Task.WaitAsync(TimeSpan.FromSeconds(15));
            await using var concurrent = database.CreateContext();
            var updated = await concurrent.ModerationReports.Where(r => r.Id == reportId)
                .ExecuteUpdateAsync(s => s.SetProperty(r => r.Reason, "edited while restoring"));
            Assert.Equal(1, updated);
        }
        finally { gate.Release.TrySetResult(); }

        using var response = await attempt;
        await AssertCodeAsync(response, HttpStatusCode.Conflict, "report_state_conflict");
        await using var verify = database.CreateContext();
        Assert.Equal(hide, await verify.Posts.IgnoreQueryFilters().Where(p => p.Id == post && p.IsDeleted)
            .Select(p => p.CurrentDeletionEventId).SingleAsync());
        var report = await verify.ModerationReports.SingleAsync(r => r.Id == reportId);
        Assert.Equal("edited while restoring", report.Reason);
        Assert.True(report.IsNegative);
        Assert.False(report.IsResolved);
        Assert.Single(await verify.ContentDeletionAuditEvents.Where(e => e.TargetId == post).ToListAsync());
        Assert.Single(await (from intent in verify.ModerationTransitionIntents
            join audit in verify.ContentDeletionAuditEvents on intent.AuditEventId equals audit.Id
            where audit.TargetId == post select intent).ToListAsync());
    }

    [Theory]
    [InlineData("kind")]
    [InlineData("target")]
    [InlineData("generation")]
    [InlineData("soft_deleted")]
    public async Task BrokenExplicitReportLinkBlocksInsteadOfFallingBack(string mismatch)
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        host.Set("ApprovedAdminIds:0", (await LoginAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client)).Id);
        host.EnableRestore();
        var token = await AntiforgeryAsync(client);
        var (post, comment) = await SeedAsync();
        var (hide, reportId) = await HideWithReportAsync(services, ContentDeletionTargetKind.Post, post);
        await using var db = database.CreateContext();
        var report = db.ModerationReports.Where(r => r.Id == reportId);
        var changed = mismatch switch
        {
            "kind" => await report.ExecuteUpdateAsync(s => s.SetProperty(r => r.ContentType, ContentTypes.Comment)),
            "target" => await report.ExecuteUpdateAsync(s => s.SetProperty(r => r.ContentId, comment)),
            "generation" => await db.AiModerationDecisions.Where(d => d.ReportId == reportId)
                .ExecuteUpdateAsync(s => s.SetProperty(d => d.Generation, d => d.Generation + 1)),
            _ => await report.ExecuteUpdateAsync(s => s.SetProperty(r => r.IsDeleted, true))
        };
        Assert.Equal(1, changed);
        using var blocked = await RestoreAsync(client, $"/api/admin/posts/{post}/restore", hide, token);
        await AssertCodeAsync(blocked, HttpStatusCode.Conflict, "report_state_conflict");
        Assert.Equal(hide, await db.Posts.IgnoreQueryFilters().Where(p => p.Id == post && p.IsDeleted)
            .Select(p => p.CurrentDeletionEventId).SingleAsync());
        Assert.True(await report.IgnoreQueryFilters().Select(r => r.IsNegative && !r.IsResolved).SingleAsync());
        Assert.False(await db.ContentDeletionAuditEvents.AnyAsync(e => e.RestoresDeletionEventId == hide));
    }

    [Theory]
    [InlineData("page")]
    [InlineData("post")]
    [InlineData("job")]
    public async Task VisibilityOrdinaryAdminCommentViewsKeepPublicRowsAndReplies(string surface)
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        host.Set("ApprovedAdminIds:0", (await LoginAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client)).Id);
        var (post, root) = await SeedAsync();
        var (otherPost, hiddenRoot) = await SeedAsync();
        var now = DateTime.UtcNow;
        var visible = $"visible-{Guid.NewGuid():N}"[..28];
        var hidden = $"hidden-{Guid.NewGuid():N}"[..28];
        var descendant = $"descendant-{Guid.NewGuid():N}"[..28];
        var job = Guid.NewGuid().ToString("N");
        await using (var db = database.CreateContext())
        {
            var author = await db.Posts.Where(p => p.Id == post).Select(p => p.AuthorId).SingleAsync();
            var other = await db.Posts.Where(p => p.Id == otherPost).Select(p => p.AuthorId).SingleAsync();
            if (surface == "job")
            {
                db.Add(new JobPosting { Id = job, AuthorId = author, Title = "Job", Content = "Job", Area = "Area", Budget = 1 });
                await db.SaveChangesAsync();
            }
            var rootRow = await db.Comments.SingleAsync(c => c.Id == root);
            rootRow.Content = $"public-root-{root}";
            rootRow.CreatedAt = now.AddSeconds(3);
            if (surface == "job") { rootRow.PostId = null; rootRow.JobPostingId = job; }
            Comment Reply(string id, string authorId, string parentId, int seconds) => new()
            {
                Id = id, Content = id, AuthorId = authorId, ParentCommentId = parentId,
                PostId = rootRow.PostId, JobPostingId = rootRow.JobPostingId, CreatedAt = now.AddSeconds(seconds)
            };
            db.AddRange(Reply(visible, author, root, 2), Reply(hidden, other, root, 1), Reply(descendant, author, hidden, 0));
            await db.SaveChangesAsync();
            Assert.Equal(1, await db.Comments.Where(c => c.Id == hiddenRoot).ExecuteUpdateAsync(s => s
                .SetProperty(c => c.Content, $"hidden-root-{hiddenRoot}")
                .SetProperty(c => c.CreatedAt, now.AddMinutes(10).AddSeconds(5))));
            // Make the fixture the first page even when other tests share this database.
            foreach (var (id, offset) in new[] { (root, 4), (visible, 3), (hidden, 2), (descendant, 1) })
                Assert.Equal(1, await db.Comments.Where(c => c.Id == id)
                    .ExecuteUpdateAsync(s => s.SetProperty(c => c.CreatedAt, now.AddMinutes(10).AddSeconds(offset))));
            Assert.Equal(1, await db.Profiles.Where(p => p.Id == other).ExecuteUpdateAsync(s => s.SetProperty(p => p.IsBanned, true)));
        }

        string html;
        if (surface == "page")
        {
            using var response = await client.GetAsync("/comments");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            html = await response.Content.ReadAsStringAsync();
        }
        else
        {
            // Render the actual component and invoke its bound toggle callback on the renderer dispatcher.
            var target = surface == "job" ? typeof(ExpertBridge.Admin.Components.SubModules.JobPost)
                : typeof(ExpertBridge.Admin.Components.SubModules.Post);
            var parameters = surface == "job"
                ? new Dictionary<string, object?> { ["JobPostingResponse"] = new JobPostingResponse { Id = job, Title = "Job", Content = "Job" } }
                : new Dictionary<string, object?> { ["PostResponse"] = new PostResponse { Id = post, Title = "Post", Content = "Post" } };
            var activator = new CommentViewActivator(services, target);
            var rendering = new CommentViewServices(services, activator);
            await using var renderer = new HtmlRenderer(rendering, services.GetRequiredService<Microsoft.Extensions.Logging.ILoggerFactory>());
            html = await renderer.Dispatcher.InvokeAsync(async () =>
            {
                var component = await renderer.RenderComponentAsync(target, ParameterView.FromDictionary(parameters));
                var toggle = target.GetMethod("ToggleCommentsAsync", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!;
                await (Task)toggle.Invoke(activator.Target, null)!;
                return component.ToHtmlString();
            });
        }
        Assert.Contains($"public-root-{root}", html, StringComparison.Ordinal);
        if (surface == "page")
        {
            Assert.DoesNotContain($"hidden-root-{hiddenRoot}", html, StringComparison.Ordinal);
            Assert.Contains(">1 replies<", html, StringComparison.Ordinal);
        }
        else Assert.Contains(visible, html, StringComparison.Ordinal);
        Assert.DoesNotContain(hidden, html, StringComparison.Ordinal);
        Assert.DoesNotContain(descendant, html, StringComparison.Ordinal);
    }

    private sealed class CommentViewServices(IServiceProvider services, IComponentActivator activator) : IServiceProvider
    {
        public object? GetService(Type serviceType) => serviceType == typeof(IComponentActivator) ? activator : services.GetService(serviceType);
    }

    private sealed class CommentViewActivator(IServiceProvider services, Type target) : IComponentActivator
    {
        internal IComponent? Target { get; private set; }

        public IComponent CreateInstance(Type componentType)
        {
            var component = (IComponent)ActivatorUtilities.CreateInstance(services, componentType);
            if (componentType == target) Target = component;
            return component;
        }
    }

    [Fact]
    public async Task OnlyCurrentLinkedReportPageOffersAuditedRestore()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        host.Set("ApprovedAdminIds:0", (await LoginAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client)).Id);
        host.EnableRestore();
        var token = await AntiforgeryAsync(client);
        var (post, _) = await SeedAsync();
        var (hide, reportId) = await HideWithReportAsync(services, ContentDeletionTargetKind.Post, post);
        await using var db = database.CreateContext();
        var author = await db.ModerationReports.Where(r => r.Id == reportId).Select(r => r.AuthorId).SingleAsync();
        var decoy = new ModerationReport { ContentId = post, ContentType = ContentTypes.Post, AuthorId = author,
            Reason = "private-body copied to a decoy report", ReportedBy = ReportedBy.Ai, IsNegative = true };
        db.ModerationReports.Add(decoy);
        await db.SaveChangesAsync();

        async Task<string> PageAsync(string id)
        {
            using var response = await client.GetAsync(new Uri($"/moderation-reports/{id}", UriKind.Relative));
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.True(response.Headers.CacheControl?.NoStore);
            var html = await response.Content.ReadAsStringAsync();
            Assert.DoesNotContain("private-body copied", html, StringComparison.Ordinal);
            return html;
        }
        const string action = "Restore audited content";
        Assert.DoesNotContain(action, await PageAsync(decoy.Id), StringComparison.Ordinal);
        var hidden = await PageAsync(reportId);
        Assert.Contains(action, hidden, StringComparison.Ordinal);
        Assert.DoesNotContain("private-body post", hidden, StringComparison.Ordinal);
        using var restored = await RestoreAsync(client, $"/api/admin/posts/{post}/restore", hide, token);
        Assert.Equal(HttpStatusCode.NoContent, restored.StatusCode);
        var visible = await PageAsync(reportId);
        Assert.DoesNotContain(action, visible, StringComparison.Ordinal);
        Assert.Contains("private-body post", visible, StringComparison.Ordinal); // Public again, so previewed.
    }

    [Fact]
    public async Task ReportRestoreRequiresTheDisplayedRevisionAndLiveModeratorGrant()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        var (account, cookie) = await LoginWithCookieAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client);
        host.Set("ApprovedAdminIds:0", account.Id);
        host.EnableRestore();
        var http = new DefaultHttpContext { RequestServices = services };
        http.Request.Headers.Cookie = cookie;
        var auth = await http.AuthenticateAsync(IdentityConstants.ApplicationScheme);
        Assert.True(auth.Succeeded);
        var principal = auth.Principal!;
        var reports = services.GetRequiredService<ModerationReportService>();
        var restore = services.GetRequiredService<AdminContentRestore>();
        var (_, comment) = await SeedAsync();
        var (hide, reportId) = await HideWithReportAsync(services, ContentDeletionTargetKind.Comment, comment);
        var displayed = await reports.ReadRestoreCandidateAsync(principal, reportId);
        Assert.NotNull(displayed);
        Assert.Equal(hide, displayed.DeletionEventId);

        host.Set("ApprovedAdminIds:0", "");
        Assert.Null(await reports.ReadRestoreCandidateAsync(principal, reportId));
        Assert.Equal(403, (await restore.RestoreReportedAsync(principal, displayed)).StatusCode);
        host.Set("ApprovedAdminIds:0", account.Id);

        await using var updates = database.CreateContext();
        Assert.Equal(1, await updates.ModerationReports.Where(r => r.Id == reportId)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.Toxicity, 0.8)));
        var stale = await restore.RestoreReportedAsync(principal, displayed);
        Assert.Equal(409, stale.StatusCode);
        Assert.Equal("report_state_conflict", stale.Code);
        Assert.False(await updates.ContentDeletionAuditEvents.AnyAsync(e => e.RestoresDeletionEventId == hide));
        Assert.True(await updates.ModerationReports.Where(r => r.Id == reportId)
            .Select(r => r.IsNegative && !r.IsResolved).SingleAsync());

        var refreshed = await reports.ReadRestoreCandidateAsync(principal, reportId);
        Assert.NotNull(refreshed);
        Assert.NotEqual(displayed.Revision, refreshed.Revision);
        Assert.Equal(204, (await restore.RestoreReportedAsync(principal, refreshed)).StatusCode);
        Assert.Equal(204, (await restore.RestoreReportedAsync(principal, refreshed)).StatusCode);
        Assert.Null(await reports.ReadRestoreCandidateAsync(principal, reportId));
        await using var verify = database.CreateContext();
        Assert.True(await verify.ModerationReports.Where(r => r.Id == reportId)
            .Select(r => !r.IsNegative && r.IsResolved && r.Toxicity == 0.8).SingleAsync());
        var receipt = await verify.ContentDeletionAuditEvents.SingleAsync(e => e.RestoresDeletionEventId == hide);
        Assert.Equal(account.Id, receipt.ActorId);
        Assert.True(await verify.ModerationTransitionIntents.AnyAsync(x => x.AuditEventId == receipt.Id));
    }

    [Fact]
    public async Task LegacyPagesOnlyDisplayMetadataAndNoPostOrCommentReportActions()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var account = await LoginAsync(scope.ServiceProvider.GetRequiredService<UserManager<AdminAccount>>(), client);
        host.Set("ApprovedAdminIds:0", account.Id);
        var (post, comment) = await SeedAsync();
        await using var db = database.CreateContext();
        var author = await db.Posts.Where(p => p.Id == post).Select(p => p.AuthorId).SingleAsync();
        await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Post, post);
        await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Comment, comment);
        var postReport = new ModerationReport { ContentId = post, ContentType = ContentTypes.Post, AuthorId = author,
            Reason = "private-body copied to legacy report", IsNegative = true };
        var commentReport = new ModerationReport { ContentId = comment, ContentType = ContentTypes.Comment, AuthorId = author,
            Reason = "private-body copied to legacy report", IsNegative = true };
        db.AddRange(postReport, commentReport);
        await db.SaveChangesAsync();

        foreach (var (path, title) in new[]
        {
            ("/deleted-posts", "Deleted Posts"), ("/deleted-comments", "Deleted Comments"),
            ($"/moderation-reports/{postReport.Id}", "Moderation Report Details"),
            ($"/moderation-reports/{commentReport.Id}", "Moderation Report Details"),
            ("/moderation-reports", "Moderation Reports")
        })
        {
            using var response = await client.GetAsync(path);
            var html = await response.Content.ReadAsStringAsync();
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Contains(title, html, StringComparison.Ordinal);
            Assert.DoesNotContain("private-body", html, StringComparison.Ordinal);
            Assert.DoesNotContain("Mark as Clean Content", html, StringComparison.Ordinal);
            Assert.True(response.Headers.CacheControl?.NoStore);
        }
    }

    [Fact]
    public async Task MissingProvenanceAndOwnerDeletionAreMetadataOnlyAndNotRestorable()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        host.Set("ApprovedAdminIds:0", (await LoginAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client)).Id);
        host.EnableRestore();
        var token = await AntiforgeryAsync(client);
        var (post, _) = await SeedAsync();
        await using var db = database.CreateContext();
        await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Post, post);
        var (_, ownedComment) = await SeedAsync();
        var (aiDeletion, aiReport) = await HideWithReportAsync(services, ContentDeletionTargetKind.Comment, ownedComment);
        var authorUserId = await db.Comments.IgnoreQueryFilters().Where(c => c.Id == ownedComment)
            .Select(c => c.Author.UserId).SingleAsync();
        var legacyReport = new ModerationReport { ContentId = post, ContentType = ContentTypes.Post, IsNegative = true,
            AuthorId = await db.Posts.IgnoreQueryFilters().Where(p => p.Id == post).Select(p => p.AuthorId).SingleAsync(), Reason = "legacy" };
        db.ModerationReports.Add(legacyReport);
        await db.SaveChangesAsync();
        var ownerCommand = new OwnerDeleteContentCommand(services.GetRequiredService<IDbContextFactory<ExpertBridgeDbContext>>());
        Assert.Equal(OwnerDeleteContentResult.NoContent,
            await ownerCommand.ExecuteAsync(ContentDeletionTargetKind.Comment, ownedComment, authorUserId, Guid.NewGuid()));
        var deletion = await db.Comments.IgnoreQueryFilters().Where(c => c.Id == ownedComment)
            .Select(c => c.CurrentDeletionEventId).SingleAsync();
        Assert.NotNull(deletion);
        using var invalid = await client.GetAsync("/api/admin/deleted-content?limit=101");
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        using var list = await client.GetAsync("/api/admin/deleted-content?kind=comment&actor=user&limit=100");
        Assert.Equal(HttpStatusCode.OK, list.StatusCode);
        Assert.True(list.Headers.CacheControl?.NoStore);
        var body = await list.Content.ReadAsStringAsync();
        Assert.DoesNotContain("private-body", body, StringComparison.Ordinal);
        using var listJson = JsonDocument.Parse(body);
        var rows = listJson.RootElement.GetProperty("items").EnumerateArray().ToArray();
        Assert.All(rows, item =>
        {
            Assert.Equal("comment", item.GetProperty("kind").GetString());
            Assert.Equal("user", item.GetProperty("actor").GetString());
            Assert.Equal("owner_deletion", item.GetProperty("restoreStatus").GetString());
        });
        Assert.Contains(rows, item => item.GetProperty("id").GetString() == ownedComment);
        using var history = await client.GetAsync($"/api/admin/deleted-content?kind=post&id={post}");
        Assert.Equal(HttpStatusCode.OK, history.StatusCode);
        using var json = JsonDocument.Parse(await history.Content.ReadAsStringAsync());
        Assert.Equal("unknown", json.RootElement.GetProperty("target").GetProperty("actor").GetString());
        Assert.Equal("legacy_deletion", json.RootElement.GetProperty("target").GetProperty("restoreStatus").GetString());
        using var blockedOwner = await RestoreAsync(client, $"/api/admin/comments/{ownedComment}/restore", deletion!.Value, token);
        await AssertCodeAsync(blockedOwner, HttpStatusCode.Conflict, "deletion_not_restorable");
        using var blockedOldAi = await RestoreAsync(client, $"/api/admin/comments/{ownedComment}/restore", aiDeletion, token);
        await AssertCodeAsync(blockedOldAi, HttpStatusCode.Conflict, "deletion_not_restorable");
        using var blockedLegacy = await RestoreAsync(client, $"/api/admin/posts/{post}/restore", Guid.NewGuid(), token);
        await AssertCodeAsync(blockedLegacy, HttpStatusCode.Conflict, "deletion_not_restorable");
        await using var verify = database.CreateContext();
        var reports = await verify.ModerationReports.Where(r => r.Id == legacyReport.Id || r.Id == aiReport).ToListAsync();
        Assert.Equal(2, reports.Count);
        Assert.All(reports, r => { Assert.True(r.IsNegative); Assert.False(r.IsResolved); Assert.Null(r.LastModified); });
    }

    [Fact]
    public async Task BudgetSpansHttpAndInteractiveBoundaryAndRevocationInvalidatesRetainedPrincipal()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<AdminAccount>>();
        var (account, cookie) = await LoginWithCookieAsync(users, client);
        host.Set("ApprovedAdminIds:0", account.Id);
        host.EnableRestore();
        var token = await AntiforgeryAsync(client);
        var http = new DefaultHttpContext { RequestServices = scope.ServiceProvider };
        http.Request.Headers.Cookie = cookie;
        var auth = await http.AuthenticateAsync(IdentityConstants.ApplicationScheme);
        Assert.True(auth.Succeeded);
        var principal = auth.Principal!;
        var restore = scope.ServiceProvider.GetRequiredService<AdminContentRestore>();
        var read = scope.ServiceProvider.GetRequiredService<AdminDeletedContent>();
        var expected = Guid.NewGuid();
        Assert.NotNull(await read.ReadPageAsync(principal, null, null, false, 1, 0));

        foreach (var gate in new[] { "EnableRestore", "ContentSchemaVerified", "PrivateImmutableMediaVerified", "WorkerCutoverVerified", "ReportStateVerified", "VisibilityAndInteractionGatesVerified" })
        {
            host.Set(gate, "false");
            using var disabled = await RestoreAsync(client, "/api/admin/posts/missing/restore", expected, token);
            await AssertCodeAsync(disabled, HttpStatusCode.ServiceUnavailable, "restore_disabled");
            host.Set(gate, "true");
        }

        Assert.Equal(404, (await restore.RestoreAsync(principal, ContentDeletionTargetKind.Post, "missing", expected)).StatusCode);
        for (var index = 0; index < 9; index++)
        {
            var segment = index % 2 == 0 ? "posts" : "comments";
            using var missing = await RestoreAsync(client, $"/api/admin/{segment}/missing/restore", expected, token);
            await AssertCodeAsync(missing, HttpStatusCode.NotFound, "target_not_found");
        }
        using var limited = await RestoreAsync(client, "/api/admin/comments/missing/restore", expected, token);
        await AssertCodeAsync(limited, HttpStatusCode.TooManyRequests, "restore_rate_limited");
        Assert.True(limited.Headers.RetryAfter?.Delta > TimeSpan.Zero);
        Assert.Equal(429, (await restore.RestoreAsync(principal, ContentDeletionTargetKind.Post, "missing", expected)).StatusCode);
        using var otherClient = CreateClient(host);
        var other = await LoginAsync(users, otherClient);
        host.Set("ApprovedAdminIds:1", other.Id);
        using var otherResult = await RestoreAsync(otherClient, "/api/admin/posts/missing/restore", expected, await AntiforgeryAsync(otherClient));
        Assert.Equal(HttpStatusCode.NotFound, otherResult.StatusCode);

        host.Set("ApprovedAdminIds:0", "");
        Assert.Null(await read.ReadPageAsync(principal, null, null, false, 1, 0));
        Assert.Equal(403, (await restore.RestoreAsync(principal, ContentDeletionTargetKind.Post, "missing", expected)).StatusCode);
    }

    [Fact]
    public async Task LegacyJobActionIsRetainedButCannotActOnPostReportsOrUseAStaleJobReport()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        var (account, cookie) = await LoginWithCookieAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client);
        host.Set("ApprovedAdminIds:0", account.Id);
        var http = new DefaultHttpContext { RequestServices = services };
        http.Request.Headers.Cookie = cookie;
        var auth = await http.AuthenticateAsync(IdentityConstants.ApplicationScheme);
        Assert.True(auth.Succeeded);
        var (post, _) = await SeedAsync();
        await using var db = database.CreateContext();
        var author = await db.Posts.Where(p => p.Id == post).Select(p => p.AuthorId).SingleAsync();
        var job = new JobPosting { Title = "Example job", Content = "Test job", Area = "Remote", AuthorId = author,
            IsDeleted = true };
        var jobReport = new ModerationReport { ContentId = job.Id, ContentType = ContentTypes.JobPosting, AuthorId = author,
            Reason = "flagged", IsNegative = true };
        var postReport = new ModerationReport { ContentId = post, ContentType = ContentTypes.Post, AuthorId = author,
            Reason = "flagged", IsNegative = true };
        db.AddRange(job, jobReport, postReport);
        await db.SaveChangesAsync();

        var workflow = services.GetRequiredService<ModerationReportService>();
        Assert.Equal(JobReportChange.Blocked, await workflow.UpdateJobReportAsync(auth.Principal!, postReport, true));
        Assert.Equal(JobReportChange.Restored, await workflow.UpdateJobReportAsync(auth.Principal!, jobReport, true));
        Assert.Equal(JobReportChange.Blocked, await workflow.UpdateJobReportAsync(auth.Principal!, jobReport, true));
        await using var verify = database.CreateContext();
        Assert.False(await verify.JobPostings.IgnoreQueryFilters().Where(j => j.Id == job.Id).Select(j => j.IsDeleted).SingleAsync());
        var receipt = await verify.ModerationReports.AsNoTracking().SingleAsync(r => r.Id == jobReport.Id);
        Assert.True(receipt.IsResolved);
        Assert.False(receipt.IsNegative);
        Assert.True(await verify.ModerationReports.Where(r => r.Id == postReport.Id).Select(r => r.IsNegative).SingleAsync());
        host.Set("ApprovedAdminIds:0", "");
        Assert.Equal(JobReportChange.Denied, await workflow.UpdateJobReportAsync(auth.Principal!, receipt, true));
    }

    [Theory]
    [InlineData(ContentTypes.Post)]
    [InlineData(ContentTypes.Comment)]
    public async Task CurrentVisibleReportOffersExplicitAdminDeletionOnlyWhenReady(ContentTypes kind)
    {
        var s3 = new FakeModerationS3();
        using var host = new AdminHost(database.ConnectionString, s3: s3);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var account = await LoginAsync(scope.ServiceProvider.GetRequiredService<UserManager<AdminAccount>>(), client);
        host.Set("ApprovedAdminIds:0", account.Id);
        var (post, comment) = await SeedAsync();
        var report = await AddManualReportAsync(kind, kind == ContentTypes.Post ? post : comment);
        var path = new Uri($"/moderation-reports/{report.Id}", UriKind.Relative);
        const string action = "Delete reported content";
        Assert.DoesNotContain(action, await client.GetStringAsync(path), StringComparison.Ordinal);
        host.EnableRestore();
        Assert.DoesNotContain(action, await client.GetStringAsync(path), StringComparison.Ordinal);
        host.Set("EnableManualDelete", "true");
        var html = await client.GetStringAsync(path);
        Assert.Contains(action, html, StringComparison.Ordinal);
        // The currently public target is previewed; the report's copied reason is not.
        Assert.DoesNotContain("private-body copied", html, StringComparison.Ordinal);
        Assert.DoesNotContain("Mark as Flagged Content", html, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task ManualReportDeleteAndRestoreUseOnlyTheExactLinkedReport(ContentDeletionTargetKind kind)
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        var (account, cookie) = await LoginWithCookieAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client);
        host.Set("ApprovedAdminIds:0", account.Id);
        host.EnableRestore();
        host.Set("EnableManualDelete", "true");
        var http = new DefaultHttpContext { RequestServices = services };
        http.Request.Headers.Cookie = cookie;
        var auth = await http.AuthenticateAsync(IdentityConstants.ApplicationScheme);
        Assert.True(auth.Succeeded);
        var principal = auth.Principal!;
        var reports = services.GetRequiredService<ModerationReportService>();
        var delete = services.GetRequiredService<AdminReportedContentDelete>();
        var restore = services.GetRequiredService<AdminContentRestore>();
        var (post, comment) = await SeedAsync();
        var (target, type) = kind == ContentDeletionTargetKind.Post ? (post, ContentTypes.Post) : (comment, ContentTypes.Comment);
        var report = await AddManualReportAsync(type, target);
        var decoy = await AddManualReportAsync(type, target);
        var reviewed = await reports.ReadDeleteCandidateAsync(principal, report.Id);
        Assert.NotNull(reviewed);

        Assert.Equal(204, (await delete.DeleteAsync(principal, reviewed)).StatusCode);
        Assert.Equal(204, (await delete.DeleteAsync(principal, reviewed)).StatusCode);
        Guid deletionId;
        await using (var verify = database.CreateContext())
        {
            var audit = await verify.ContentDeletionAuditEvents.SingleAsync(e => e.TargetId == target);
            deletionId = audit.Id;
            Assert.Equal(kind, audit.TargetKind);
            Assert.Equal(ContentDeletionActorType.Admin, audit.ActorType);
            Assert.Equal(account.Id, audit.ActorId);
            Assert.Equal(ContentDeletionAuditEvent.ManualReportDeletionReasonCode, audit.Reason);
            Assert.Equal(report.Id, audit.LinkedModerationReportId);
            Assert.Equal(reviewed.Revision, audit.LinkedModerationReportRevision);
            var command = services.GetRequiredService<ModerationContentCommand>();
            var actor = TrustedModerationActor.FromAuthorizedAdmin(account.Id);
            Assert.Equal(ModerationContentStatus.OperationConflict, (await command.DeleteReportedAsync(kind, target,
                reviewed.Generation, actor, decoy.Id, reviewed.Revision, audit.OperationId)).Status);
            Assert.Equal(ModerationContentStatus.OperationConflict, (await command.DeleteReportedAsync(kind, target,
                reviewed.Generation, actor, report.Id, reviewed.Revision == "1" ? "2" : "1", audit.OperationId)).Status);
            Assert.True(await verify.ModerationTransitionIntents.AnyAsync(i => i.AuditEventId == deletionId));
            Assert.True(await verify.ContentDeletionMediaManifests.AnyAsync(m => m.DeletionEventId == deletionId));
            Assert.True(await verify.ModerationReports.Where(r => r.Id == report.Id)
                .Select(r => r.IsResolved && r.IsNegative && r.LastModified != null && r.Reason == report.Reason).SingleAsync());
            Assert.Equal(deletionId, kind == ContentDeletionTargetKind.Post
                ? await verify.Posts.IgnoreQueryFilters().Where(p => p.Id == target && p.IsDeleted).Select(p => p.CurrentDeletionEventId).SingleAsync()
                : await verify.Comments.IgnoreQueryFilters().Where(c => c.Id == target && c.IsDeleted).Select(c => c.CurrentDeletionEventId).SingleAsync());
        }
        Assert.Null(await reports.ReadDeleteCandidateAsync(principal, report.Id));
        Assert.Null(await reports.ReadRestoreCandidateAsync(principal, decoy.Id));
        var restoring = await reports.ReadRestoreCandidateAsync(principal, report.Id);
        Assert.NotNull(restoring);
        Assert.Equal(deletionId, restoring.DeletionEventId);
        Assert.NotEqual(reviewed.Revision, restoring.Revision);
        Assert.Equal(204, (await restore.RestoreReportedAsync(principal, restoring)).StatusCode);
        Assert.Equal(204, (await restore.RestoreReportedAsync(principal, restoring)).StatusCode);
        Assert.Equal("stale_generation", (await delete.DeleteAsync(principal, reviewed)).Code);

        await using var reloaded = database.CreateContext();
        Assert.True(kind == ContentDeletionTargetKind.Post ? await reloaded.PublicPosts().AnyAsync(p => p.Id == target)
            : await reloaded.PublicComments().AnyAsync(c => c.Id == target));
        var resolved = await reloaded.ModerationReports.SingleAsync(r => r.Id == report.Id);
        Assert.True(resolved.IsResolved);
        Assert.False(resolved.IsNegative);
        Assert.Equal(report.Reason, resolved.Reason);
        Assert.Equal(report.Toxicity, resolved.Toxicity);
        Assert.True(await reloaded.ModerationReports.Where(r => r.Id == decoy.Id)
            .Select(r => !r.IsResolved && !r.IsNegative && r.LastModified == null).SingleAsync());
        Assert.Equal(2, await reloaded.ContentDeletionAuditEvents.CountAsync(e => e.TargetId == target));
        var receipt = await reloaded.ContentDeletionAuditEvents.SingleAsync(e => e.RestoresDeletionEventId == deletionId);
        Assert.True(await reloaded.ModerationTransitionIntents.AnyAsync(i => i.AuditEventId == receipt.Id));
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task ResolvedCleanAiReportStillSupportsAReviewedManualDeleteAndRestore(ContentDeletionTargetKind kind)
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        var (_, principal) = await LoginModeratorAsync(host, client, services);
        var reports = services.GetRequiredService<ModerationReportService>();
        var (post, comment) = await SeedAsync();
        var target = kind == ContentDeletionTargetKind.Post ? post : comment;
        var reportId = await CleanDecisionReportAsync(services, kind, target);
        await using (var db = database.CreateContext())
            Assert.True(await db.ModerationReports.Where(r => r.Id == reportId)
                .Select(r => r.IsResolved && !r.IsNegative && r.ReportedBy == ReportedBy.Ai).SingleAsync());

        var reviewed = await reports.ReadDeleteCandidateAsync(principal, reportId);
        Assert.NotNull(reviewed);
        Assert.Equal(204, (await services.GetRequiredService<AdminReportedContentDelete>().DeleteAsync(principal, reviewed)).StatusCode);
        Assert.Null(await reports.ReadDeleteCandidateAsync(principal, reportId));
        var restoring = await reports.ReadRestoreCandidateAsync(principal, reportId);
        Assert.NotNull(restoring);
        Assert.Equal(204, (await services.GetRequiredService<AdminContentRestore>().RestoreReportedAsync(principal, restoring)).StatusCode);
        await using var verify = database.CreateContext();
        Assert.True(await verify.ModerationReports.Where(r => r.Id == reportId).Select(r => r.IsResolved && !r.IsNegative).SingleAsync());
        Assert.Equal(2, await verify.ContentDeletionAuditEvents.CountAsync(e => e.TargetId == target));
    }

    private async Task<string> CleanDecisionReportAsync(IServiceProvider services, ContentDeletionTargetKind kind, string id)
    {
        await using var db = database.CreateContext();
        var generation = kind == ContentDeletionTargetKind.Post
            ? await db.Posts.Where(p => p.Id == id).Select(p => p.ModerationGeneration).SingleAsync()
            : await db.Comments.Where(c => c.Id == id).Select(c => c.ModerationGeneration).SingleAsync();
        var result = await services.GetRequiredService<ModerationContentCommand>().ApplyAiDecisionAsync(kind, id, generation,
            DateTimeOffset.UtcNow.AddMinutes(5), TrustedModerationActor.FromConfiguredAi("test-ai"), false,
            new InappropriateLanguageDetectionResponse { Toxicity = 0.1 });
        Assert.Equal(ModerationContentStatus.Applied, result.Status);
        return await db.AiModerationDecisions.Where(d => d.TargetKind == kind && d.TargetId == id && d.Generation == generation)
            .Select(d => d.ReportId).SingleAsync();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task PendingReportCanBeResolvedWithoutContentChangeWhileContentWritesAreOff(ContentDeletionTargetKind kind)
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        var (account, cookie) = await LoginWithCookieAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client);
        host.Set("ApprovedAdminIds:0", account.Id); // No restore or manual-delete readiness flags.
        var http = new DefaultHttpContext { RequestServices = services };
        http.Request.Headers.Cookie = cookie;
        var principal = (await http.AuthenticateAsync(IdentityConstants.ApplicationScheme)).Principal!;
        var reports = services.GetRequiredService<ModerationReportService>();
        var resolve = services.GetRequiredService<AdminReportResolution>();
        var (post, comment) = await SeedAsync();
        var target = kind == ContentDeletionTargetKind.Post ? post : comment;
        var report = await AddManualReportAsync(kind == ContentDeletionTargetKind.Post ? ContentTypes.Post : ContentTypes.Comment, target);
        await using var db = database.CreateContext();
        var generation = kind == ContentDeletionTargetKind.Post
            ? await db.Posts.Where(p => p.Id == target).Select(p => p.ModerationGeneration).SingleAsync()
            : await db.Comments.Where(c => c.Id == target).Select(c => c.ModerationGeneration).SingleAsync();

        Assert.Null(await reports.ReadDeleteCandidateAsync(principal, report.Id));
        var reviewed = await reports.ReadResolveCandidateAsync(principal, report.Id);
        Assert.NotNull(reviewed);
        Assert.Equal(1, await db.ModerationReports.Where(r => r.Id == report.Id)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.Toxicity, 0.95)));
        var stale = await resolve.ResolveAsync(principal, reviewed);
        Assert.Equal((409, "report_state_conflict"), (stale.StatusCode, stale.Code));
        Assert.False(await db.ModerationReports.Where(r => r.Id == report.Id).Select(r => r.IsResolved).SingleAsync());

        host.Set("ApprovedAdminIds:0", "");
        Assert.Null(await reports.ReadResolveCandidateAsync(principal, report.Id));
        Assert.Equal(403, (await resolve.ResolveAsync(principal, reviewed)).StatusCode);
        Assert.Equal(403, (await resolve.ResolveAsync(new ClaimsPrincipal(), reviewed)).StatusCode);
        host.Set("ApprovedAdminIds:0", account.Id);

        var current = await reports.ReadResolveCandidateAsync(principal, report.Id);
        Assert.NotNull(current);
        Assert.NotEqual(reviewed.Revision, current.Revision);
        Assert.Equal(204, (await resolve.ResolveAsync(principal, current)).StatusCode);
        Assert.Equal(409, (await resolve.ResolveAsync(principal, current)).StatusCode);
        Assert.Null(await reports.ReadResolveCandidateAsync(principal, report.Id));

        await using var verify = database.CreateContext();
        var resolved = await verify.ModerationReports.AsNoTracking().SingleAsync(r => r.Id == report.Id);
        Assert.True(resolved.IsResolved);
        Assert.False(resolved.IsNegative);
        Assert.NotNull(resolved.LastModified);
        Assert.Equal((report.Reason, 0.95), (resolved.Reason, resolved.Toxicity));
        Assert.Equal(generation, kind == ContentDeletionTargetKind.Post
            ? await verify.PublicPosts().Where(p => p.Id == target).Select(p => p.ModerationGeneration).SingleAsync()
            : await verify.PublicComments().Where(c => c.Id == target).Select(c => c.ModerationGeneration).SingleAsync());
        Assert.False(await verify.ContentDeletionAuditEvents.AnyAsync(e => e.TargetId == target));
    }

    [Fact]
    public async Task ResolvingTheReportOfACurrentAiDeletionKeepsItsExactRestoreLink()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        var (_, principal) = await LoginModeratorAsync(host, client, services);
        var reports = services.GetRequiredService<ModerationReportService>();
        var (post, _) = await SeedAsync();
        var (hide, reportId) = await HideWithReportAsync(services, ContentDeletionTargetKind.Post, post);
        var reviewed = await reports.ReadResolveCandidateAsync(principal, reportId);
        Assert.NotNull(reviewed);
        Assert.Equal(204, (await services.GetRequiredService<AdminReportResolution>().ResolveAsync(principal, reviewed)).StatusCode);
        await using var db = database.CreateContext();
        Assert.True(await db.ModerationReports.Where(r => r.Id == reportId).Select(r => r.IsResolved && r.IsNegative).SingleAsync());
        Assert.Equal(hide, await db.Posts.IgnoreQueryFilters().Where(p => p.Id == post && p.IsDeleted)
            .Select(p => p.CurrentDeletionEventId).SingleAsync());

        // Resolution keeps the violation flag the AI restore link is keyed on, so the exact deletion stays restorable.
        var restoring = await reports.ReadRestoreCandidateAsync(principal, reportId);
        Assert.NotNull(restoring);
        Assert.Equal(hide, restoring.DeletionEventId);
        Assert.Equal(204, (await services.GetRequiredService<AdminContentRestore>().RestoreReportedAsync(principal, restoring)).StatusCode);
        Assert.True(await db.ModerationReports.Where(r => r.Id == reportId).Select(r => r.IsResolved && !r.IsNegative).SingleAsync());
        Assert.True(await db.PublicPosts().AnyAsync(p => p.Id == post));
    }

    [Fact]
    public async Task ReportResolutionRejectsJobAndResolvedReportsAndSharesTheModeratorBudget()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        var (_, principal) = await LoginModeratorAsync(host, client, services);
        var reports = services.GetRequiredService<ModerationReportService>();
        var resolve = services.GetRequiredService<AdminReportResolution>();
        var (post, _) = await SeedAsync();
        await using var db = database.CreateContext();
        var author = await db.Posts.Where(p => p.Id == post).Select(p => p.AuthorId).SingleAsync();
        var job = new JobPosting { Title = "Job", Content = "Job", Area = "Remote", AuthorId = author };
        var jobReport = new ModerationReport { ContentId = job.Id, ContentType = ContentTypes.JobPosting, AuthorId = author,
            Reason = "flagged", IsNegative = true };
        db.AddRange(job, jobReport);
        await db.SaveChangesAsync();
        var cleanReport = await CleanDecisionReportAsync(services, ContentDeletionTargetKind.Post, post);
        Assert.Null(await reports.ReadResolveCandidateAsync(principal, jobReport.Id));
        Assert.Null(await reports.ReadResolveCandidateAsync(principal, cleanReport));
        var jobRevision = await db.Database.SqlQuery<string>($"""
            SELECT xmin::text AS "Value" FROM "ModerationReports" WHERE "Id" = {jobReport.Id}
            """).SingleAsync();
        var forged = new AdminReportResolveCandidate(jobReport.Id, jobRevision);
        Assert.Equal((409, "report_state_conflict"), ((await resolve.ResolveAsync(principal, forged)).StatusCode,
            (await resolve.ResolveAsync(principal, forged)).Code));
        Assert.False(await db.ModerationReports.Where(r => r.Id == jobReport.Id).Select(r => r.IsResolved).SingleAsync());
        Assert.Equal(400, (await resolve.ResolveAsync(principal, forged with { Revision = "not-a-revision" })).StatusCode);

        // Two attempts above plus eight more exhaust the shared ten-per-minute moderator budget.
        for (var attempt = 0; attempt < 8; attempt++)
            Assert.Equal(409, (await resolve.ResolveAsync(principal, forged)).StatusCode);
        var limited = await resolve.ResolveAsync(principal, forged);
        Assert.Equal((429, "moderation_rate_limited"), (limited.StatusCode, limited.Code));
        Assert.NotNull(limited.RetryAfter);
        Assert.Equal(429, (await services.GetRequiredService<AdminContentRestore>()
            .RestoreAsync(principal, ContentDeletionTargetKind.Post, "missing", Guid.NewGuid())).StatusCode);
    }

    [Theory]
    [InlineData(ContentTypes.Post)]
    [InlineData(ContentTypes.Comment)]
    public async Task ReportPageOffersResolutionAndPreviewsOnlyCurrentlyPublicContent(ContentTypes type)
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var services = scope.ServiceProvider;
        host.Set("ApprovedAdminIds:0", (await LoginAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client)).Id);
        var (post, comment) = await SeedAsync();
        var marker = $"visible-preview-{Guid.NewGuid():N}";
        await using var db = database.CreateContext();
        Assert.Equal(1, type == ContentTypes.Post
            ? await db.Posts.Where(p => p.Id == post).ExecuteUpdateAsync(s => s.SetProperty(p => p.Title, $"{marker}-title")
                .SetProperty(p => p.Content, $"{marker}-body"))
            : await db.Comments.Where(c => c.Id == comment).ExecuteUpdateAsync(s => s.SetProperty(c => c.Content, $"{marker}-body")));
        var target = type == ContentTypes.Post ? post : comment;
        var report = await AddManualReportAsync(type, target);
        var path = new Uri($"/moderation-reports/{report.Id}", UriKind.Relative);
        const string action = "Resolve without content change";

        var visible = await client.GetStringAsync(path);
        Assert.Contains(action, visible, StringComparison.Ordinal);
        Assert.Contains($"{marker}-body", visible, StringComparison.Ordinal);
        if (type == ContentTypes.Post) Assert.Contains($"{marker}-title", visible, StringComparison.Ordinal);
        Assert.DoesNotContain("private-body copied", visible, StringComparison.Ordinal);

        // Effective visibility, not the row flag: a banned author hides the item from the preview.
        var author = report.AuthorId;
        Assert.Equal(1, await db.Profiles.Where(p => p.Id == author).ExecuteUpdateAsync(s => s.SetProperty(p => p.IsBanned, true)));
        Assert.DoesNotContain(marker, await client.GetStringAsync(path), StringComparison.Ordinal);
        Assert.Equal(1, await db.Profiles.Where(p => p.Id == author).ExecuteUpdateAsync(s => s.SetProperty(p => p.IsBanned, false)));
        var kind = type == ContentTypes.Post ? ContentDeletionTargetKind.Post : ContentDeletionTargetKind.Comment;
        await HideAsync(services, kind, target, TrustedModerationActor.FromConfiguredAi("test-ai"));
        var hidden = await client.GetStringAsync(path);
        Assert.DoesNotContain(marker, hidden, StringComparison.Ordinal);
        Assert.Contains(action, hidden, StringComparison.Ordinal);

        var resolved = await AddManualReportAsync(type, target, resolved: true);
        Assert.DoesNotContain(action, await client.GetStringAsync(new Uri($"/moderation-reports/{resolved.Id}", UriKind.Relative)),
            StringComparison.Ordinal);
    }

    [Fact]
    public async Task ManualDeleteRequiresAllReadinessAttestationsAndLiveAdminGrant()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var (account, principal) = await LoginModeratorAsync(host, client, scope.ServiceProvider);
        var reports = scope.ServiceProvider.GetRequiredService<ModerationReportService>();
        var delete = scope.ServiceProvider.GetRequiredService<AdminReportedContentDelete>();
        var (post, _) = await SeedAsync();
        var report = await AddManualReportAsync(ContentTypes.Post, post);
        var reviewed = await reports.ReadDeleteCandidateAsync(principal, report.Id);
        Assert.NotNull(reviewed);

        foreach (var flag in new[] { "EnableManualDelete", "ContentSchemaVerified", "PrivateImmutableMediaVerified",
                     "WorkerCutoverVerified", "ReportStateVerified", "VisibilityAndInteractionGatesVerified" })
        {
            host.Set(flag, "false");
            Assert.Null(await reports.ReadDeleteCandidateAsync(principal, report.Id));
            var unavailable = await delete.DeleteAsync(principal, reviewed);
            Assert.Equal(503, unavailable.StatusCode);
            Assert.Equal("manual_delete_disabled", unavailable.Code);
            host.Set(flag, "true");
        }

        host.Set("ApprovedAdminIds:0", account.Email);
        Assert.Equal(403, (await delete.DeleteAsync(principal, reviewed)).StatusCode);
        host.Set("ApprovedAdminIds:0", account.Id);
        Assert.True((await scope.ServiceProvider.GetRequiredService<UserManager<AdminAccount>>().UpdateSecurityStampAsync(account)).Succeeded);
        Assert.Null(await reports.ReadDeleteCandidateAsync(principal, report.Id));
        Assert.Equal(403, (await delete.DeleteAsync(principal, reviewed)).StatusCode);
        Assert.Equal(403, (await delete.DeleteAsync(new ClaimsPrincipal(), reviewed)).StatusCode);
        var command = scope.ServiceProvider.GetRequiredService<ModerationContentCommand>();
        var denied = await command.DeleteReportedAsync(ContentDeletionTargetKind.Post, post, reviewed.Generation,
            TrustedModerationActor.FromConfiguredAi("test-ai"), report.Id, reviewed.Revision, Guid.NewGuid());
        Assert.Equal(ModerationContentStatus.UnauthorizedActor, denied.Status);
        await using var verify = database.CreateContext();
        Assert.True(await verify.PublicPosts().AnyAsync(p => p.Id == post));
        Assert.False(await verify.ContentDeletionAuditEvents.AnyAsync(e => e.TargetId == post));
    }

    [Fact]
    public async Task ManualRestoreRejectsStaleReviewAndBrokenLinkedReport()
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var (_, principal) = await LoginModeratorAsync(host, client, scope.ServiceProvider);
        var reports = scope.ServiceProvider.GetRequiredService<ModerationReportService>();
        var (post, _) = await SeedAsync();
        var report = await AddManualReportAsync(ContentTypes.Post, post);
        var reviewed = await reports.ReadDeleteCandidateAsync(principal, report.Id);
        Assert.NotNull(reviewed);
        Assert.Equal(204, (await scope.ServiceProvider.GetRequiredService<AdminReportedContentDelete>()
            .DeleteAsync(principal, reviewed)).StatusCode);
        var restoring = await reports.ReadRestoreCandidateAsync(principal, report.Id);
        Assert.NotNull(restoring);
        await using var updates = database.CreateContext();
        Assert.Equal(1, await updates.ModerationReports.Where(r => r.Id == report.Id)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.Toxicity, 0.9)));
        var stale = await scope.ServiceProvider.GetRequiredService<AdminContentRestore>().RestoreReportedAsync(principal, restoring);
        Assert.Equal(409, stale.StatusCode);
        Assert.Equal("report_state_conflict", stale.Code);

        // A report that no longer describes the target is not treated as an unlinked deletion by event-only restore.
        Assert.Equal(1, await updates.ModerationReports.Where(r => r.Id == report.Id)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.ContentId, "different-post")));
        Assert.Null(await reports.ReadRestoreCandidateAsync(principal, report.Id));
        var token = await AntiforgeryAsync(client);
        using var blocked = await RestoreAsync(client, $"/api/admin/posts/{post}/restore", restoring.DeletionEventId, token);
        await AssertCodeAsync(blocked, HttpStatusCode.Conflict, "report_state_conflict");
        Assert.Equal(restoring.DeletionEventId, await updates.Posts.IgnoreQueryFilters().Where(p => p.Id == post && p.IsDeleted)
            .Select(p => p.CurrentDeletionEventId).SingleAsync());
        Assert.False(await updates.ContentDeletionAuditEvents.AnyAsync(e => e.RestoresDeletionEventId == restoring.DeletionEventId));
        Assert.True(await updates.ModerationReports.Where(r => r.Id == report.Id)
            .Select(r => r.IsResolved && r.IsNegative && r.Toxicity == 0.9).SingleAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ManualDeleteRejectsAReportEditEvenWithoutTimestampChange(bool concurrent)
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var (_, principal) = await LoginModeratorAsync(host, client, scope.ServiceProvider);
        var reports = scope.ServiceProvider.GetRequiredService<ModerationReportService>();
        var delete = scope.ServiceProvider.GetRequiredService<AdminReportedContentDelete>();
        var (post, _) = await SeedAsync();
        var report = await AddManualReportAsync(ContentTypes.Post, post);
        var reviewed = await reports.ReadDeleteCandidateAsync(principal, report.Id);
        Assert.NotNull(reviewed);

        Task<AdminDeleteResult>? attempt = null;
        await using (var writer = database.CreateContext())
        {
            await using var tx = concurrent ? await writer.Database.BeginTransactionAsync() : null;
            if (concurrent)
            {
                // Hold the author so the delete pauses after its pending-report check, inside its transaction.
                await writer.Database.ExecuteSqlAsync($"""
                    SELECT 1 FROM "Profiles" WHERE "Id" = {report.AuthorId} FOR UPDATE
                    """);
                attempt = delete.DeleteAsync(principal, reviewed);
                using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
                await using var monitor = database.CreateContext();
                while (!await monitor.Database.SqlQuery<bool>($"""
                    SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
                        AND wait_event_type = 'Lock' AND query LIKE '%FOR SHARE OF p, u%') AS "Value"
                    """).SingleAsync(deadline.Token))
                {
                    await Task.Delay(20, deadline.Token);
                }
            }
            Assert.Equal(1, await writer.ModerationReports.Where(r => r.Id == report.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(r => r.Toxicity, 0.9)));
            if (tx is not null) await tx.CommitAsync();
        }

        var result = await (attempt ?? delete.DeleteAsync(principal, reviewed));
        Assert.Equal(409, result.StatusCode);
        Assert.Equal("report_state_conflict", result.Code);
        await using var verify = database.CreateContext();
        Assert.True(await verify.PublicPosts().AnyAsync(p => p.Id == post));
        // No audit event means no intent or manifest could have been retained for the rolled-back attempt.
        Assert.False(await verify.ContentDeletionAuditEvents.AnyAsync(e => e.TargetId == post));
        Assert.True(await verify.ModerationReports.Where(r => r.Id == report.Id)
            .Select(r => !r.IsResolved && !r.IsNegative && r.Toxicity == 0.9 && r.LastModified == report.LastModified).SingleAsync());
        var refreshed = await reports.ReadDeleteCandidateAsync(principal, report.Id);
        Assert.NotNull(refreshed);
        Assert.NotEqual(reviewed.Revision, refreshed.Revision);
        Assert.Equal(204, (await delete.DeleteAsync(principal, refreshed)).StatusCode);
    }

    [Theory]
    [InlineData("generation", "stale_generation")]
    [InlineData("hidden_parent", "target_unavailable")]
    [InlineData("hidden_thread", "target_unavailable")]
    [InlineData("banned_author", "target_unavailable")]
    public async Task ManualCommentDeleteRechecksEffectiveVisibilityAndGeneration(string state, string expected)
    {
        using var host = new AdminHost(database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var (_, principal) = await LoginModeratorAsync(host, client, scope.ServiceProvider);
        var reports = scope.ServiceProvider.GetRequiredService<ModerationReportService>();
        var (post, parent) = await SeedAsync();
        await using var db = database.CreateContext();
        var author = await db.Comments.Where(c => c.Id == parent).Select(c => c.AuthorId).SingleAsync();
        var reply = new Comment { AuthorId = author, PostId = post, ParentCommentId = parent, Content = "private-body reply" };
        db.Add(reply);
        await db.SaveChangesAsync();
        var report = await AddManualReportAsync(ContentTypes.Comment, reply.Id);
        var reviewed = await reports.ReadDeleteCandidateAsync(principal, report.Id);
        Assert.NotNull(reviewed);

        var changed = state switch
        {
            "generation" => await db.Comments.Where(c => c.Id == reply.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(c => c.Content, "edited reply")),
            "hidden_parent" => await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Comment, parent),
            "hidden_thread" => await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Post, post),
            _ => await db.Profiles.Where(p => p.Id == author).ExecuteUpdateAsync(s => s.SetProperty(p => p.IsBanned, true))
        };
        Assert.Equal(1, changed);
        var result = await scope.ServiceProvider.GetRequiredService<AdminReportedContentDelete>().DeleteAsync(principal, reviewed);
        Assert.Equal(409, result.StatusCode);
        Assert.Equal(expected, result.Code);
        if (state != "generation") Assert.Null(await reports.ReadDeleteCandidateAsync(principal, report.Id));
        await using var reloaded = database.CreateContext();
        Assert.True(await reloaded.Comments.AnyAsync(c => c.Id == reply.Id));
        Assert.False(await reloaded.ContentDeletionAuditEvents.AnyAsync(e => e.TargetId == reply.Id));
        Assert.False(await reloaded.ModerationReports.Where(r => r.Id == report.Id).Select(r => r.IsResolved).SingleAsync());
    }

    private static async Task<(AdminAccount Account, ClaimsPrincipal Principal)> LoginModeratorAsync(AdminHost host,
        HttpClient client, IServiceProvider services)
    {
        var (account, cookie) = await LoginWithCookieAsync(services.GetRequiredService<UserManager<AdminAccount>>(), client);
        host.Set("ApprovedAdminIds:0", account.Id);
        host.EnableRestore();
        host.Set("EnableManualDelete", "true");
        var http = new DefaultHttpContext { RequestServices = services };
        http.Request.Headers.Cookie = cookie;
        var auth = await http.AuthenticateAsync(IdentityConstants.ApplicationScheme);
        Assert.True(auth.Succeeded);
        return (account, auth.Principal!);
    }

    [Fact]
    public async Task UpgradedRuntimeCanAppendButCannotRewriteTheManualReportLink()
    {
        await using var container = new PostgreSqlBuilder("pgvector/pgvector:pg18").Build();
        await container.StartAsync();
        var options = new DbContextOptionsBuilder<ExpertBridgeDbContext>().UseNpgsql(container.GetConnectionString(), o => o.UseVector()).Options;
        await using var owner = new ExpertBridgeDbContext(options);
        var migrator = owner.GetService<IMigrator>();
        await migrator.MigrateAsync("20261208110000_AddPostEnrichmentWork");
        var (post, _) = await SeedAsync(owner);
        var report = await AddManualReportAsync(owner, ContentTypes.Post, post);
        var legacy = Guid.NewGuid();
        Assert.Equal(1, await owner.Database.ExecuteSqlAsync($"""
            INSERT INTO "ContentDeletionAuditEvents" ("Id", "OperationId", "TargetKind", "TargetId", "Action", "ActorType", "ActorId", "Reason", "OccurredAt")
            VALUES ({legacy}, {Guid.NewGuid()}, 1, {post}, 1, 3, 'prior-admin', 'prior-unlinked-delete', now())
            """));
        await migrator.MigrateAsync();
        Assert.False(owner.Database.HasPendingModelChanges());
        var prior = await owner.ContentDeletionAuditEvents.SingleAsync(e => e.Id == legacy);
        Assert.Null(prior.LinkedModerationReportId);
        Assert.Null(prior.LinkedModerationReportRevision);

        // Existing content DML is operator-managed; use the published artifact for the new objects and audit ACL.
        const string loginRole = "manual_admin_runtime";
        var password = Guid.NewGuid().ToString("N");
        var grants = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "content-runtime-grants.sql"));
        var provision = await container.ExecScriptAsync($$"""
            \set ON_ERROR_STOP on
            CREATE ROLE manual_admin_runtime LOGIN PASSWORD '{{password}}' NOSUPERUSER NOCREATEDB NOCREATEROLE;
            GRANT SELECT, UPDATE ON "Posts", "Comments" TO manual_admin_runtime;
            GRANT SELECT ON "Profiles", "Users", "PostMedias", "CommentMedias", "ModerationReports", "JobPostings" TO manual_admin_runtime;
            GRANT UPDATE ("LastModified") ON "Profiles", "Users", "PostMedias", "CommentMedias" TO manual_admin_runtime;
            GRANT UPDATE ("IsResolved", "IsNegative", "LastModified") ON "ModerationReports" TO manual_admin_runtime;
            \set runtime_role {{loginRole}}
            \set notification_receipts_worker 0
            {{grants}}
            """);
        Assert.True(provision.ExitCode == 0, provision.Stderr);
        var runtime = new NpgsqlConnectionStringBuilder(container.GetConnectionString()) { Username = loginRole, Password = password };
        using var host = new AdminHost(runtime.ConnectionString, adminConnectionString: database.ConnectionString);
        using var client = CreateClient(host);
        using var scope = host.Services.CreateScope();
        var (_, principal) = await LoginModeratorAsync(host, client, scope.ServiceProvider);
        var reports = scope.ServiceProvider.GetRequiredService<ModerationReportService>();
        var reviewed = await reports.ReadDeleteCandidateAsync(principal, report.Id);
        Assert.NotNull(reviewed);
        Assert.Equal(204, (await scope.ServiceProvider.GetRequiredService<AdminReportedContentDelete>()
            .DeleteAsync(principal, reviewed)).StatusCode);
        var link = await owner.ContentDeletionAuditEvents.SingleAsync(e => e.LinkedModerationReportId == report.Id);

        await using var connection = new NpgsqlConnection(runtime.ConnectionString);
        await connection.OpenAsync();
        await using var denied = new NpgsqlCommand("""
            UPDATE "ContentDeletionAuditEvents" SET "LinkedModerationReportRevision" = '1' WHERE "Id" = $1
            """, connection);
        denied.Parameters.Add(new NpgsqlParameter { Value = link.Id });
        var acl = await Assert.ThrowsAsync<PostgresException>(() => denied.ExecuteNonQueryAsync());
        Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, acl.SqlState);
        Assert.DoesNotContain("append-only", acl.MessageText, StringComparison.Ordinal);
        await using var missingLink = new NpgsqlCommand("""
            INSERT INTO "ContentDeletionAuditEvents" ("Id", "OperationId", "TargetKind", "TargetId", "Action", "ActorType", "ActorId", "Reason", "OccurredAt")
            SELECT gen_random_uuid(), gen_random_uuid(), "TargetKind", "TargetId", "Action", "ActorType", "ActorId", "Reason", "OccurredAt"
            FROM "ContentDeletionAuditEvents" WHERE "Id" = $1
            """, connection);
        missingLink.Parameters.Add(new NpgsqlParameter { Value = link.Id });
        var shape = await Assert.ThrowsAsync<PostgresException>(() => missingLink.ExecuteNonQueryAsync());
        Assert.Equal(PostgresErrorCodes.CheckViolation, shape.SqlState);
        Assert.Equal("CK_ContentDeletionAuditEvents_ManualReport", shape.ConstraintName);

        var restoring = await reports.ReadRestoreCandidateAsync(principal, report.Id);
        Assert.NotNull(restoring);
        var token = await AntiforgeryAsync(client);
        using var restored = await RestoreAsync(client, $"/api/admin/posts/{post}/restore", link.Id, token);
        Assert.Equal(HttpStatusCode.NoContent, restored.StatusCode);
        Assert.True(await owner.PublicPosts().AnyAsync(p => p.Id == post));
        Assert.True(await owner.ModerationReports.Where(r => r.Id == report.Id).Select(r => r.IsResolved && !r.IsNegative).SingleAsync());
    }

    private async Task<ModerationReport> AddManualReportAsync(ContentTypes kind, string targetId, bool resolved = false)
    {
        await using var db = database.CreateContext();
        return await AddManualReportAsync(db, kind, targetId, resolved);
    }

    private static async Task<ModerationReport> AddManualReportAsync(ExpertBridgeDbContext db, ContentTypes kind, string targetId,
        bool resolved = false)
    {
        var authorId = kind == ContentTypes.Post
            ? await db.Posts.IgnoreQueryFilters().Where(p => p.Id == targetId).Select(p => p.AuthorId).SingleAsync()
            : await db.Comments.IgnoreQueryFilters().Where(c => c.Id == targetId).Select(c => c.AuthorId).SingleAsync();
        var report = new ModerationReport { ContentId = targetId, ContentType = kind, AuthorId = authorId,
            Reason = "private-body copied to a manual report", ReportedBy = ReportedBy.User, Toxicity = 0.7, IsResolved = resolved };
        db.ModerationReports.Add(report);
        await db.SaveChangesAsync();
        return report;
    }

    private async Task<(string Post, string Comment)> SeedAsync()
    {
        await using var db = database.CreateContext();
        return await SeedAsync(db);
    }

    private static async Task<(string Post, string Comment)> SeedAsync(ExpertBridgeDbContext db)
    {
        var unique = Guid.NewGuid().ToString("N");
        var user = new User { Email = $"{unique}@example.test", Username = unique, ProviderId = unique,
            FirstName = "Example", LastName = "Author" };
        var profile = new Profile { User = user, Email = user.Email, Username = unique, FirstName = user.FirstName,
            LastName = user.LastName };
        var post = new Post { Author = profile, AuthorId = profile.Id, Title = "private-body post title", Content = "private-body post" };
        var comment = new Comment { Author = profile, AuthorId = profile.Id, Post = post, Content = "private-body comment" };
        db.Add(comment);
        await db.SaveChangesAsync();
        return (post.Id, comment.Id);
    }

    private async Task<Guid> HideAsync(IServiceProvider services, ContentDeletionTargetKind kind, string id, TrustedModerationActor actor)
    {
        await using var db = database.CreateContext();
        var generation = kind == ContentDeletionTargetKind.Post
            ? await db.Posts.Where(p => p.Id == id).Select(p => p.ModerationGeneration).SingleAsync()
            : await db.Comments.Where(c => c.Id == id).Select(c => c.ModerationGeneration).SingleAsync();
        var command = new ModerationContentCommand(services.GetRequiredService<IDbContextFactory<ExpertBridgeDbContext>>(),
            new SqlModerationMediaGate(), new FakeObjectVerifier());
        var result = actor.Type == ContentDeletionActorType.Ai
            ? await ModerationTestHides.AiAsync(command, kind, id, generation, actor)
            : await ModerationTestHides.AdminAsync(database, command, kind, id, generation, actor);
        Assert.Equal(ModerationContentStatus.Applied, result.Status);
        return result.EventId!.Value;
    }

    private async Task<(Guid EventId, string ReportId)> HideWithReportAsync(IServiceProvider services,
        ContentDeletionTargetKind kind, string id)
    {
        await using var db = database.CreateContext();
        var generation = kind == ContentDeletionTargetKind.Post
            ? await db.Posts.Where(p => p.Id == id).Select(p => p.ModerationGeneration).SingleAsync()
            : await db.Comments.Where(c => c.Id == id).Select(c => c.ModerationGeneration).SingleAsync();
        var command = services.GetRequiredService<ModerationContentCommand>();
        var result = await command.ApplyAiDecisionAsync(kind, id, generation, DateTimeOffset.UtcNow.AddMinutes(5),
            TrustedModerationActor.FromConfiguredAi("test-ai"), true, new InappropriateLanguageDetectionResponse { Toxicity = 0.9 });
        Assert.Equal(ModerationContentStatus.Applied, result.Status);
        var report = await db.AiModerationDecisions.SingleAsync(d => d.TargetKind == kind && d.TargetId == id && d.Generation == generation);
        Assert.Equal(result.EventId, report.DeletionEventId);
        return (result.EventId!.Value, report.ReportId);
    }

    private static async Task<AdminAccount> LoginAsync(UserManager<AdminAccount> users, HttpClient client) =>
        (await LoginWithCookieAsync(users, client)).Account;

    private static async Task<(AdminAccount Account, string Cookie)> LoginWithCookieAsync(UserManager<AdminAccount> users, HttpClient client)
    {
        var email = $"{Guid.NewGuid():N}@example.test";
        var password = $"{Guid.NewGuid():N}Aa9!";
        var account = new AdminAccount { UserName = email, Email = email, EmailConfirmed = true };
        Assert.True((await users.CreateAsync(account, password)).Succeeded);
        using var get = await client.GetAsync("/Account/Login");
        Assert.Equal(HttpStatusCode.OK, get.StatusCode);
        var html = await get.Content.ReadAsStringAsync();
        var csrf = Regex.Match(html, "name=\"__RequestVerificationToken\"[^>]+value=\"([^\"]+)\"",
            RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1));
        Assert.True(csrf.Success);
        using var form = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["_handler"] = "login", ["__RequestVerificationToken"] = WebUtility.HtmlDecode(csrf.Groups[1].Value),
            ["Input.Email"] = email, ["Input.Password"] = password
        });
        using var post = await client.PostAsync("/Account/Login", form);
        Assert.Equal(HttpStatusCode.Redirect, post.StatusCode);
        var cookie = Assert.Single(post.Headers.GetValues("Set-Cookie"), v => v.StartsWith(".AspNetCore.Identity.Application=", StringComparison.Ordinal));
        return (account, cookie[..cookie.IndexOf(';')]);
    }

    private static async Task<string> AntiforgeryAsync(HttpClient client)
    {
        using var response = await client.GetAsync("/api/admin/antiforgery");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return json.RootElement.GetProperty("requestToken").GetString()!;
    }

    private static async Task<HttpResponseMessage> RestoreAsync(HttpClient client, string path, Guid eventId,
        string? token = null, string? origin = null)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, path)
        {
            Content = JsonContent.Create(new { expectedDeletionEventId = eventId })
        };
        if (token is not null) request.Headers.Add("RequestVerificationToken", token);
        if (origin is not null) request.Headers.Add("Origin", origin);
        return await client.SendAsync(request);
    }

    private static async Task AssertCodeAsync(HttpResponseMessage response, HttpStatusCode status, string code)
    {
        Assert.Equal(status, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(code, json.RootElement.GetProperty("code").GetString());
    }

    private sealed class FakeObjectVerifier : IModerationMediaObjectVerifier
    {
        public Task<bool> AllExistAsync(IReadOnlyList<string> keys, CancellationToken cancellationToken) => Task.FromResult(true);
    }

    private static HttpClient CreateClient(AdminHost host) => host.CreateClient(new WebApplicationFactoryClientOptions
    {
        AllowAutoRedirect = false,
        BaseAddress = new Uri("https://admin.example.test")
    });

    private sealed class PausingModerationGate(ContentDeletionAction action = ContentDeletionAction.Restore) : IModerationMediaGate
    {
        private readonly SqlModerationMediaGate _gate = new();
        internal TaskCompletionSource<ModerationMediaTransition> Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task<bool> CanTransitionAsync(ExpertBridgeDbContext db, ModerationMediaTransition transition,
            CancellationToken cancellationToken)
        {
            var allowed = await _gate.CanTransitionAsync(db, transition, cancellationToken);
            if (transition.Action == action)
            {
                Entered.TrySetResult(transition);
                await Release.Task.WaitAsync(cancellationToken);
            }
            return allowed;
        }
    }

    private sealed class AdminHost(string connectionString, IModerationMediaGate? mediaGate = null,
        string environment = "Testing", string? adminConnectionString = null, FakeModerationS3? s3 = null) : WebApplicationFactory<App>
    {
        private readonly IConfigurationRoot _settings = new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?>
            {
                ["ConnectionStrings:Postgresql"] = connectionString,
                ["ConnectionStrings:AdminDb"] = adminConnectionString ?? connectionString,
                ["ConnectionStrings:Redis"] = "",
                ["Redis:InstanceName"] = "admin-test",
                ["MessageBroker:Host"] = "rabbitmq://127.0.0.1:1",
                ["MessageBroker:Username"] = "test",
                ["MessageBroker:Password"] = "test",
                ["Serilog:WriteTo:0:Name"] = "Console",
                ["Serilog:MinimumLevel:Default"] = "Error",
                ["OTEL_EXPORTER_OTLP_ENDPOINT"] = ""
            }).AddInMemoryCollection(s3 is null ? [] : FakeModerationS3.Settings).Build();

        internal void Set(string key, string? value) => _settings[$"AdminModeration:{key}"] = value;

        internal void SetSetting(string key, string? value) => _settings[key] = value;

        internal void EnableRestore()
        {
            foreach (var gate in new[] { "EnableRestore", "ContentSchemaVerified", "PrivateImmutableMediaVerified", "WorkerCutoverVerified", "ReportStateVerified", "VisibilityAndInteractionGatesVerified" })
                Set(gate, "true");
        }

        protected override IHost CreateHost(IHostBuilder builder)
        {
            // Minimal-host registrations capture configuration before ConfigureAppConfiguration runs.
            builder.ConfigureHostConfiguration(config => config.AddConfiguration(_settings));
            return base.CreateHost(builder);
        }

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.UseEnvironment(environment);
            builder.ConfigureAppConfiguration((_, config) =>
            {
                config.Sources.Clear();
                config.AddConfiguration(_settings);
            });
            builder.ConfigureServices(services =>
            {
                // No broker or external telemetry workers in the fixture.
                services.RemoveAll<IHostedService>();
                if (s3 is null) services.AddSingleton<IModerationMediaObjectVerifier, FakeObjectVerifier>();
                else s3.Register(services);
                if (mediaGate is not null) services.AddSingleton(mediaGate);
            });
        }
    }
}