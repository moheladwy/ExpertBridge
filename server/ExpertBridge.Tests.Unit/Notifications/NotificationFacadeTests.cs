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

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task NotifyJobOfferCreatedAsync_IncludesFormattedBudgetInNotification(bool maximumTitle)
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
            Title = maximumTitle
                ? new string('x', ExpertBridge.Core.Entities.GlobalEntitiesConstraints.MaxTitleLength)
                : "Website redesign",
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
        const string prefix = "Alex wants to hire you: ";
        const string suffix = " ($12,345.67)";
        var expected = maximumTitle
            ? prefix + offer.Title[..(Notification.MaxMessageLength - 1 - prefix.Length - suffix.Length)] + "…" + suffix
            : prefix + offer.Title + suffix;
        request.Notifications.Single().Message.ShouldBe(expected);
        request.Notifications.Single().RecipientId.ShouldBe("worker-profile");
        // The worker's offers live on the Received tab; the bare /offers route opens Sent.
        request.Notifications.Single().ActionUrl.ShouldBe("/offers?tab=received");
    }

    [Fact]
    public async Task ChatPreview_BoundsValidMaximumLengthBodyWithoutChangingIt()
    {
        var publishEndpoint = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        var body = new string('x', ExpertBridge.Core.Entities.GlobalEntitiesConstraints.MaxContentLetterLength);
        var message = new ExpertBridge.Core.Entities.Messages.Message
        {
            ChatId = "chat", SenderId = "sender", Content = body,
            Sender = new Profile { Id = "sender", FirstName = "Sam", Email = "sender@example.test", Username = "sender" }
        };

        await new NotificationFacade(publishEndpoint).NotifyNewMessageReceivedAsync(message, "recipient", "job");

        var preview = PublishedItem(publishEndpoint);
        const string prefix = "Sam sent you a message: ";
        preview.Message.ShouldBe(prefix + body[..(Notification.MaxMessageLength - 1 - prefix.Length)] + "…");
        preview.ActionUrl.ShouldBe("/my-jobs/job");
        message.Content.ShouldBe(body);
    }

    [Theory]
    [InlineData("e\u0301", 1)]
    [InlineData("👩‍💻", 2)]
    [InlineData("👍🏽", 2)]
    public void ApprovalPreview_DropsTheWholeGraphemeAtTheCutoff(string cluster, int availableUnits)
    {
        const string prefix = "Sam submitted your job for approval: ";
        var title = new string('x', Notification.MaxMessageLength - 1 - availableUnits - prefix.Length);
        var worker = new Profile { Id = "worker", FirstName = "Sam", Email = "worker@example.test", Username = "worker" };
        var job = new Job { Id = "job", AuthorId = "hirer", WorkerId = worker.Id, Title = title + cluster + "end", Description = "work" };

        NotificationFacade.CreateJobPendingApprovalNotification(job, worker).Message.ShouldBe(prefix + title + "…");
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    public async Task SharedPreview_CountsSupplementaryCharactersInTheUtf16Budget(int overflow)
    {
        const string prefix = "Sam accepted your application for: ";
        var title = new string('x', Notification.MaxMessageLength - prefix.Length - "🚀".Length);
        var source = title + "🚀" + (overflow == 1 ? "x" : "");

        var preview = await PublishAcceptanceAsync("Sam", source);

        preview.Message.ShouldBe(prefix + title + (overflow == 1 ? "…" : "🚀"));
    }

    [Fact]
    public async Task SharedPreview_ReplacesUnpairedSurrogatesAndNulButPreservesValidPairs()
    {
        const string source = "start\uD800-\uDC00-\0-🚀";
        var preview = await PublishAcceptanceAsync("Sam", source);
        preview.Message.ShouldBe("Sam accepted your application for: start�-�-�-🚀");
    }

    [Fact]
    public async Task SharedPreview_UsesOnlyEllipsisWhenFirstGraphemeDoesNotFit()
    {
        var preview = await PublishAcceptanceAsync("a" + new string('\u0301', Notification.MaxMessageLength), "work");
        preview.Message.ShouldBe("…");
    }

    [Theory]
    [InlineData(2000)]
    [InlineData(2001)]
    public async Task SharedAndApprovalPreview_UsePostgresCharacterLimitForOptionalIcon(int count)
    {
        const string origin = "https://example.test/";
        var url = origin + string.Concat(Enumerable.Repeat("🚀", count - origin.Length));
        var expected = count > 2000 ? null : url;
        var preview = await PublishAcceptanceAsync("Sam", "title", url);
        preview.IconUrl.ShouldBe(expected);
        preview.IconActionUrl.ShouldBe("/profile/sender");
        var worker = new Profile { Id = "worker", Email = "worker@example.test", Username = "worker", ProfilePictureUrl = url };
        var job = new Job { Id = "job", AuthorId = "hirer", WorkerId = worker.Id, Title = "title", Description = "work" };
        NotificationFacade.CreateJobPendingApprovalNotification(job, worker).IconUrl.ShouldBe(expected);
        worker.ProfilePictureUrl.ShouldBe(url);
    }

    private static async Task<SendNotificationMessage> PublishAcceptanceAsync(string name, string title, string? icon = null)
    {
        var publishEndpoint = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        var sender = new Profile
        {
            Id = "sender", FirstName = name, Email = "sender@example.test", Username = "sender", ProfilePictureUrl = icon
        };
        var recipient = new Profile { Id = "worker", Email = "worker@example.test", Username = "worker" };
        await new NotificationFacade(publishEndpoint).NotifyJobAcceptedAsync(
            new Job { Id = "job", AuthorId = sender.Id, WorkerId = recipient.Id, Title = title, Description = "work" }, sender, recipient);
        return PublishedItem(publishEndpoint);
    }

    private static SendNotificationMessage PublishedItem(IPublishEndpoint endpoint) =>
        ((PublishEndpointProxy)(object)endpoint).PublishedMessage.ShouldBeOfType<SendNotificationsRequestMessage>()
        .Notifications.Single();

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
