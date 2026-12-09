// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using ExpertBridge.Notifications.Messaging;
using StackExchange.Redis;

namespace ExpertBridge.Notifications.Extensions;

/// <summary>
///     Provides dependency injection extension methods for configuring notification services in the application.
/// </summary>
public static class ServicesExtensions
{
    /// <summary>
    /// Registers the messaging publisher. The API calls this after <see cref="AddNotifications{TBuilder}"/>,
    /// which owns SignalR and the shared Redis backplane also used by the notification worker.
    /// </summary>
    public static TBuilder AddMessaging<TBuilder>(this TBuilder builder)
        where TBuilder : IHostApplicationBuilder
    {
        builder.Services.AddScoped<MessageRealtimePublisher>();
        return builder;
    }

    /// <summary>Registers SignalR, the optional Redis backplane, and scoped notification services.</summary>
    /// <remarks>The broker registration is separate; the worker consumes the batches published by the facade.</remarks>
    public static TBuilder AddNotifications<TBuilder>(this TBuilder builder)
        where TBuilder : IHostApplicationBuilder
    {
        var signalR = builder.Services.AddSignalR();
        var redisConnectionString = builder.Configuration.GetConnectionString("Redis");
        if (!string.IsNullOrWhiteSpace(redisConnectionString))
        {
            // The worker publishes while the API owns the client connections.
            var prefix = builder.Configuration["Notifications:BackplaneChannelPrefix"] ?? "ExpertBridge.Notifications";
            signalR.AddStackExchangeRedis(redisConnectionString, options =>
                options.Configuration.ChannelPrefix = RedisChannel.Literal(prefix));
        }

        // Services
        builder.Services.AddScoped<NotificationFacade>();
        builder.Services.AddScoped<RecipientRealtimePublisher>();

        return builder;
    }
}
