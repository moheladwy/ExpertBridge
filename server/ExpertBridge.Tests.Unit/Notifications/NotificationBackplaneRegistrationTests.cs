// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Notifications;
using ExpertBridge.Notifications.Extensions;
using ExpertBridge.Notifications.Messaging;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace ExpertBridge.Tests.Unit.Notifications;

public sealed class NotificationBackplaneRegistrationTests
{
    [Fact]
    public void AddNotifications_WithSharedRedis_RegistersCrossHostHubDelivery()
    {
        var builder = Host.CreateApplicationBuilder();
        builder.Configuration["ConnectionStrings:Redis"] = "localhost:6379";
        builder.AddNotifications();
        using var host = builder.Build();

        var lifetime = host.Services.GetRequiredService<HubLifetimeManager<NotificationsHub>>();

        lifetime.GetType().Name.ShouldBe("RedisHubLifetimeManager`1");
    }

    [Fact]
    public void AddMessaging_AfterNotifications_UsesTheSharedRedisBackplane()
    {
        var builder = Host.CreateApplicationBuilder();
        builder.Configuration["ConnectionStrings:Redis"] = "localhost:6379";
        builder.AddNotifications();
        builder.AddMessaging();
        using var host = builder.Build();

        var lifetime = host.Services.GetRequiredService<HubLifetimeManager<MessagingHub>>();

        lifetime.GetType().Name.ShouldBe("RedisHubLifetimeManager`1");
    }
}
