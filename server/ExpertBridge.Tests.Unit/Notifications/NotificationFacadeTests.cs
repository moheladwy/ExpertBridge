// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Globalization;
using System.Reflection;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Notifications;
using MassTransit;

namespace ExpertBridge.Tests.Unit.Notifications;

public sealed class NotificationFacadeTests
{
    [Fact]
    public async Task NotifyJobAcceptedAsync_NotifiesOnlyCounterpartyAndLinksToJob()
    {
        var publishEndpoint = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        var publishProxy = (PublishEndpointProxy)(object)publishEndpoint;
        var facade = new NotificationFacade(publishEndpoint);
        var sender = new Profile
        {
            Id = "hirer", FirstName = "Alex", Email = "hirer@example.test", Username = "hirer"
        };
        var worker = new Profile { Id = "worker", Email = "worker@example.test", Username = "worker" };
        var job = new Job
        {
            Id = "job-42", Title = "Website redesign", Description = "Redesign the site", AuthorId = sender.Id,
            Author = sender, WorkerId = worker.Id, Worker = worker
        };

        await facade.NotifyJobAcceptedAsync(job, sender, job.Worker);

        var notification = publishProxy.PublishedMessage.ShouldBeOfType<SendNotificationsRequestMessage>()
            .Notifications.Single();
        notification.RecipientId.ShouldBe("worker");
        notification.SenderId.ShouldBe("hirer");
        notification.ActionUrl.ShouldBe("/my-jobs/job-42");
        notification.Message.ShouldBe("Alex accepted your application for: Website redesign");
    }

    [Fact]
    public async Task NotifyJobAcceptedAsync_DescribesWorkerAcceptingTheOffer()
    {
        var publishEndpoint = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        var publishProxy = (PublishEndpointProxy)(object)publishEndpoint;
        var facade = new NotificationFacade(publishEndpoint);
        var author = new Profile { Id = "hirer", FirstName = "Alex", Email = "hirer@example.test", Username = "hirer" };
        var worker = new Profile { Id = "worker", FirstName = "Sam", Email = "worker@example.test", Username = "worker" };
        var job = new Job
        {
            Id = "job-42", Title = "Website redesign", Description = "Redesign the site", AuthorId = author.Id,
            Author = author, WorkerId = worker.Id, Worker = worker
        };

        await facade.NotifyJobAcceptedAsync(job, worker, author);

        var notification = publishProxy.PublishedMessage.ShouldBeOfType<SendNotificationsRequestMessage>()
            .Notifications.Single();
        notification.RecipientId.ShouldBe(author.Id);
        notification.SenderId.ShouldBe(worker.Id);
        notification.Message.ShouldBe("Sam accepted your offer: Website redesign");
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void PendingApprovalMessage_TruncatesAtACompleteUnicodeCharacter(bool pairCrossesCutoff)
    {
        const string prefix = "Sam submitted your job for approval: ";
        const string emoji = "🚀";
        var cutoff = Notification.MaxMessageLength - 1;
        var emojiOffset = cutoff - (pairCrossesCutoff ? 1 : emoji.Length);
        var leadingTitle = new string('x', emojiOffset - prefix.Length);
        var worker = new Profile { Id = "worker", FirstName = "Sam", Email = "worker@example.test", Username = "worker" };
        var job = new Job
        {
            Id = "job-42", AuthorId = "hirer", WorkerId = worker.Id, Description = "Prepare the deliverable",
            Title = leadingTitle + emoji + new string('y', 10)
        };

        var notification = NotificationFacade.CreateJobPendingApprovalNotification(job, worker);

        var expectedEmoji = pairCrossesCutoff ? string.Empty : emoji;
        notification.Message.ShouldBe(prefix + leadingTitle + expectedEmoji + "…");
    }

    [Fact]
    public async Task NotifyJobOfferCreatedAsync_IncludesFormattedBudgetInNotification()
    {
        var publishEndpoint = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        var publishProxy = (PublishEndpointProxy)(object)publishEndpoint;
        var facade = new NotificationFacade(publishEndpoint);
        var author = new Profile
        {
            Id = "author-profile",
            UserId = "author-user",
            Email = "author@example.test",
            Username = "author",
            FirstName = "Alex"
        };
        var offer = new JobOffer
        {
            Id = "offer-1",
            Title = "Website redesign",
            Description = "Refresh the site",
            Budget = 12345.67m,
            Area = "Remote",
            AuthorId = author.Id,
            WorkerId = "worker-profile",
            Author = author,
            Worker = new Profile
            {
                Id = "worker-profile",
                UserId = "worker-user",
                Email = "worker@example.test",
                Username = "worker"
            }
        };

        var priorCulture = CultureInfo.CurrentCulture;
        CultureInfo.CurrentCulture = CultureInfo.GetCultureInfo("fr-FR");
        try
        {
            await facade.NotifyJobOfferCreatedAsync(offer);
        }
        finally
        {
            CultureInfo.CurrentCulture = priorCulture;
        }

        var request = publishProxy.PublishedMessage.ShouldBeOfType<SendNotificationsRequestMessage>();
        request.Notifications.Single().Message.ShouldContain("$12,345.67");
        request.Notifications.Single().RecipientId.ShouldBe("worker-profile");
    }

    public class PublishEndpointProxy : DispatchProxy
    {
        public object? PublishedMessage { get; private set; }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.Name == "Publish")
            {
                PublishedMessage = args?.FirstOrDefault();
                return Task.CompletedTask;
            }

            throw new NotSupportedException($"Unexpected publish endpoint call: {targetMethod?.Name}");
        }
    }
}
