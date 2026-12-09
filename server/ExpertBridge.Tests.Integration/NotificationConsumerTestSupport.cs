// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Collections.Concurrent;
using System.Diagnostics.CodeAnalysis;
using System.Reflection;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Notifications;
using ExpertBridge.Notifications.Models;
using MassTransit;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Tests.Integration;

internal static class NotificationConsumerTestSupport
{
    public static ConsumeContext<SendNotificationsRequestMessage> Envelope(Guid? id,
        List<SendNotificationMessage> items, CancellationToken cancellationToken = default)
    {
        var context = DispatchProxy.Create<ConsumeContext<SendNotificationsRequestMessage>, EnvelopeProxy>();
        var proxy = (EnvelopeProxy)(object)context;
        proxy.Id = id;
        proxy.Batch = new SendNotificationsRequestMessage { Notifications = items };
        proxy.Cancellation = cancellationToken;
        return context;
    }

    public static SendNotificationMessage Item(string recipient, string text = "Test notification") => new()
    {
        RecipientId = recipient, SenderId = "sender", Message = text, ActionUrl = "/my-jobs/test",
        IconActionUrl = "/profile/sender"
    };

    internal sealed class ContextFactory(Func<ExpertBridgeDbContext> create) : IDbContextFactory<ExpertBridgeDbContext>
    {
        public ExpertBridgeDbContext CreateDbContext() => create();
    }

    [SuppressMessage("Performance", "CA1812", Justification = "DispatchProxy instantiates this type at runtime.")]
    [SuppressMessage("Performance", "CA1852", Justification = "DispatchProxy subclasses this type at runtime.")]
    internal class EnvelopeProxy : DispatchProxy
    {
        internal Guid? Id { get; set; }
        internal SendNotificationsRequestMessage Batch { get; set; } = null!;
        internal CancellationToken Cancellation { get; set; }

        protected override object? Invoke(MethodInfo? method, object?[]? args) => method?.Name switch
        {
            "get_Message" => Batch,
            "get_MessageId" => Id,
            "get_CancellationToken" => Cancellation,
            _ => throw new NotSupportedException(method?.Name)
        };
    }

    internal sealed class RecordingHub(Func<string, NotificationResponse, Task>? receive = null)
        : IHubContext<NotificationsHub, INotificationClient>, IHubClients<INotificationClient>
    {
        public ConcurrentQueue<(string Group, NotificationResponse Notice)> Attempts { get; } = new();

        IHubClients<INotificationClient> IHubContext<NotificationsHub, INotificationClient>.Clients => this;
        IGroupManager IHubContext<NotificationsHub, INotificationClient>.Groups => throw new NotSupportedException();

        public INotificationClient Group(string groupName) => new GroupClient(this, groupName);
        public INotificationClient All => throw new NotSupportedException();
        public INotificationClient AllExcept(IReadOnlyList<string> excludedConnectionIds) => throw new NotSupportedException();
        public INotificationClient Client(string connectionId) => throw new NotSupportedException();
        public INotificationClient Clients(IReadOnlyList<string> connectionIds) => throw new NotSupportedException();
        public INotificationClient Groups(IReadOnlyList<string> groupNames) => throw new NotSupportedException();
        public INotificationClient GroupExcept(string groupName, IReadOnlyList<string> excludedConnectionIds) =>
            throw new NotSupportedException();
        public INotificationClient User(string userId) => throw new NotSupportedException();
        public INotificationClient Users(IReadOnlyList<string> userIds) => throw new NotSupportedException();

        private Task ReceiveAsync(string group, NotificationResponse notice)
        {
            Attempts.Enqueue((group, notice));
            return receive?.Invoke(group, notice) ?? Task.CompletedTask;
        }

        private sealed class GroupClient(RecordingHub hub, string group) : INotificationClient
        {
            public Task ReceiveNotification(NotificationResponse notification) => hub.ReceiveAsync(group, notification);
        }
    }
}
