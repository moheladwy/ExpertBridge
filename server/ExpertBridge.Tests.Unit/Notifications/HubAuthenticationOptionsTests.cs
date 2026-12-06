// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Api.Services;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;

namespace ExpertBridge.Tests.Unit.Notifications;

public sealed class HubAuthenticationOptionsTests
{
    [Theory]
    [InlineData("/api/notificationsHub", true)]
    [InlineData("/api/messagingHub", true)]
    [InlineData("/api/messagingHub/negotiate", true)]
    [InlineData("/api/jobs", false)]
    public async Task BrowserTransportToken_IsLimitedToRealtimeHubPaths(string path, bool usesToken)
    {
        var builder = Host.CreateApplicationBuilder();
        builder.Configuration["Firebase:ProjectId"] = "test-project";
        builder.Configuration["Authentication:Firebase:Issuer"] = "https://example.test/test-project";
        var firebase = typeof(JobService).Assembly.GetType("ExpertBridge.Api.Extensions.Firebase", true)!;
        firebase.GetMethod("AddFirebaseAuthentication")!
            .MakeGenericMethod(typeof(HostApplicationBuilder)).Invoke(null, [builder]);
        using var host = builder.Build();
        var options = host.Services.GetRequiredService<IOptionsMonitor<JwtBearerOptions>>()
            .Get(JwtBearerDefaults.AuthenticationScheme);
        var request = new DefaultHttpContext();
        request.Request.Path = path;
        request.Request.QueryString = new QueryString("?access_token=synthetic-test-token");
        var context = new MessageReceivedContext(request,
            new AuthenticationScheme(JwtBearerDefaults.AuthenticationScheme, null, typeof(JwtBearerHandler)),
            options);

        await options.Events.MessageReceived(context);

        context.Token.ShouldBe(usesToken ? "synthetic-test-token" : null);
    }
}
