using System.Diagnostics;
using System.Threading.RateLimiting;

namespace ExpertBridge.Api.Extensions;

/// <summary>
///     A fixed-window limiter that knows when its current window ends, so a rejection can say how long is really
///     left instead of a whole window.
/// </summary>
/// <remarks>
///     <see cref="FixedWindowRateLimiter" /> reports <see cref="MetadataName.RetryAfter" /> as a multiple of the
///     window, whatever the elapsed time. This wrapper drives the inner limiter's replenishment itself (the partitioned
///     limiter calls <see cref="TryReplenish" /> on its timer) and records when each window starts, then reports the
///     time left in the current window plus any further whole windows the inner lease asked for.
/// </remarks>
internal sealed class DeadlineFixedWindowLimiter : ReplenishingRateLimiter
{
    private readonly Lock _gate = new();
    private readonly FixedWindowRateLimiter _inner;
    private readonly TimeSpan _window;
    private long _windowStart;

    /// <summary>Initializes a new instance of the <see cref="DeadlineFixedWindowLimiter" /> class.</summary>
    /// <param name="options">The window options; <see cref="FixedWindowRateLimiterOptions.AutoReplenishment" /> is ignored.</param>
    public DeadlineFixedWindowLimiter(FixedWindowRateLimiterOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        _window = options.Window;
        _inner = new FixedWindowRateLimiter(new FixedWindowRateLimiterOptions
        {
            PermitLimit = options.PermitLimit,
            QueueLimit = options.QueueLimit,
            QueueProcessingOrder = options.QueueProcessingOrder,
            Window = options.Window,
            AutoReplenishment = false
        });
        // Taken after the inner limiter's own start, so whenever this window has elapsed, the inner one has too.
        _windowStart = Stopwatch.GetTimestamp();
    }

    /// <inheritdoc />
    public override bool IsAutoReplenishing => false;

    /// <inheritdoc />
    public override TimeSpan ReplenishmentPeriod => _window;

    /// <inheritdoc />
    public override TimeSpan? IdleDuration => _inner.IdleDuration;

    /// <inheritdoc />
    public override bool TryReplenish()
    {
        lock (_gate)
        {
            if (Stopwatch.GetElapsedTime(_windowStart) < _window)
            {
                return false;
            }

            _inner.TryReplenish();
            _windowStart = Stopwatch.GetTimestamp();
            return true;
        }
    }

    /// <inheritdoc />
    public override RateLimiterStatistics? GetStatistics() => _inner.GetStatistics();

    /// <summary>The time left until the current window ends, never negative.</summary>
    internal TimeSpan Remaining
    {
        get
        {
            lock (_gate)
            {
                var left = _window - Stopwatch.GetElapsedTime(_windowStart);
                return left > TimeSpan.Zero ? left : TimeSpan.Zero;
            }
        }
    }

    /// <inheritdoc />
    protected override RateLimitLease AttemptAcquireCore(int permitCount) => WithDeadline(_inner.AttemptAcquire(permitCount));

    /// <inheritdoc />
    protected override async ValueTask<RateLimitLease> AcquireAsyncCore(int permitCount,
        CancellationToken cancellationToken) =>
        WithDeadline(await _inner.AcquireAsync(permitCount, cancellationToken));

    /// <inheritdoc />
    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _inner.Dispose();
        }

        base.Dispose(disposing);
    }

    /// <inheritdoc />
    protected override async ValueTask DisposeAsyncCore()
    {
        await _inner.DisposeAsync();
        await base.DisposeAsyncCore();
    }

    private RateLimitLease WithDeadline(RateLimitLease lease)
    {
        if (lease.IsAcquired || !lease.TryGetMetadata(MetadataName.RetryAfter, out var wholeWindows))
        {
            return lease;
        }

        lease.Dispose();
        // The inner lease counts whole windows: the current one is only partly left, the rest are ahead in full.
        var further = wholeWindows > _window ? wholeWindows - _window : TimeSpan.Zero;
        return new RejectedLease(Remaining + further);
    }

    private sealed class RejectedLease(TimeSpan retryAfter) : RateLimitLease
    {
        public override bool IsAcquired => false;

        public override IEnumerable<string> MetadataNames => [MetadataName.RetryAfter.Name];

        public override bool TryGetMetadata(string metadataName, out object? metadata)
        {
            if (metadataName == MetadataName.RetryAfter.Name)
            {
                metadata = retryAfter;
                return true;
            }

            metadata = null;
            return false;
        }
    }
}
