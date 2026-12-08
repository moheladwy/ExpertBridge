using System.Reflection;
using ExpertBridge.Application.Services;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Worker.Consumers;
using ExpertBridge.Worker.Services;
using MassTransit;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace ExpertBridge.Tests.Integration;

public sealed class AuditedAiModerationPipelineTests
{
    [Theory]
    [InlineData(false, 0)]
    [InlineData(true, 1)]
    public async Task UnversionedPostIsNotForwardedButJobPostingIs(bool jobPosting, int publishCount)
    {
        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        var consumer = new PostProcessingPipelineConsumer(NullLogger<PostProcessingPipelineConsumer>.Instance, publisher,
            Readiness(TimeProvider.System), new AuditedPostEnrichmentMode(true));
        var message = new PostProcessingPipelineMessage
        {
            PostId = "target", Title = "title", Content = "body", AuthorId = "author",
            IsJobPosting = jobPosting, IsSafeContent = false
        };
        await consumer.Consume(BrokerProxy.Create<ConsumeContext<PostProcessingPipelineMessage>>(message));
        var forwarded = ((BrokerProxy)(object)publisher).Published;
        forwarded.Count.ShouldBe(publishCount);
        if (jobPosting)
        {
            var detection = forwarded.Single().ShouldBeOfType<DetectInappropriatePostMessage>();
            detection.IsJobPosting.ShouldBeTrue();
            detection.Content.ShouldBe("body");
        }
    }

    [Theory]
    [InlineData(true, false, 1)]
    [InlineData(true, true, 0)]
    [InlineData(false, false, 0)]
    public async Task PostPipelinePreservesItsRevisionAndDeadline(bool enabled, bool expired, int count)
    {
        var clock = new ModerationTestClock();
        var expires = clock.GetUtcNow().AddMinutes(expired ? 0 : 1);
        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        var consumer = new PostProcessingPipelineConsumer(NullLogger<PostProcessingPipelineConsumer>.Instance, publisher,
            Readiness(clock, enabled), new AuditedPostEnrichmentMode(true));
        await consumer.Consume(BrokerProxy.Create<ConsumeContext<PostProcessingPipelineMessage>>(new PostProcessingPipelineMessage
        {
            PostId = "target", Title = "do not forward", Content = "do not forward", IsJobPosting = false,
            IsSafeContent = false, ModerationGeneration = 11, ModerationExpiresAt = expires
        }));
        var forwarded = ((BrokerProxy)(object)publisher).Published;
        forwarded.Count.ShouldBe(count);
        if (count != 0)
        {
            var message = forwarded.Single().ShouldBeOfType<DetectInappropriatePostMessage>();
            message.PostId.ShouldBe("target");
            message.ModerationGeneration.ShouldBe(11);
            message.ModerationExpiresAt.ShouldBe(expires);
            message.Title.ShouldBeNull();
            message.Content.ShouldBeNull();
        }
    }

    internal static AuditedAiModerationReadiness Readiness(TimeProvider clock, bool enabled = true) => new(
        Options.Create(new AuditedAiModerationOptions
        {
            Enabled = enabled, ContentSchemaVerified = true, LegacyWorkersQuiesced = true,
            PrivateImmutableMediaVerified = true, SystemActorId = "fixture-system"
        }), clock, new ModerationTestObjectVerifier());
}

internal sealed class ModerationTestClock : TimeProvider
{
    public DateTimeOffset Now { get; set; } = new(2025, 1, 2, 3, 4, 5, TimeSpan.Zero);
    public override DateTimeOffset GetUtcNow() => Now;
}

internal sealed class ModerationTestObjectVerifier : IModerationMediaObjectVerifier
{
    public Task<bool> AllExistAsync(IReadOnlyList<string> keys, CancellationToken cancellationToken) => Task.FromResult(true);
}

public class BrokerProxy : DispatchProxy
{
    private object? _message;
    private readonly List<object> _published = [];
    public IReadOnlyList<object> Published => _published;

    public static T Create<T>(object? message = null) where T : class
    {
        var proxy = Create<T, BrokerProxy>();
        ((BrokerProxy)(object)proxy)._message = message;
        return proxy;
    }

    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) => targetMethod?.Name switch
    {
        "get_Message" => _message,
        "get_CancellationToken" => CancellationToken.None,
        "Publish" when args is { Length: > 0 } => Capture(args[0]!),
        _ => throw new NotSupportedException(targetMethod?.Name)
    };

    private Task Capture(object message)
    {
        _published.Add(message);
        return Task.CompletedTask;
    }
}
