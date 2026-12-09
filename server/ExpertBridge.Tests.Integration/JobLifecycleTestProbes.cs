using System.Collections.Concurrent;
using System.Data.Common;
using System.Diagnostics.CodeAnalysis;
using System.Reflection;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace ExpertBridge.Tests.Integration;

internal static class JobLifecycleTestProbes
{
    public static async Task WaitForLockAsync(PostgresFixture database, string applicationName, Task competing,
        string queryPattern)
    {
        await using var db = database.CreateContext();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        while (!competing.IsCompleted && !timeout.IsCancellationRequested)
        {
            if (await db.Database.SqlQuery<bool>($"""
                SELECT EXISTS (SELECT FROM pg_stat_activity WHERE application_name = {applicationName}
                    AND wait_event_type = 'Lock' AND query LIKE {queryPattern}) AS "Value"
                """).SingleAsync(timeout.Token)) return;
            await Task.Delay(20, timeout.Token);
        }
        Assert.Fail("Expected competing PostgreSQL command to be waiting on a lock.");
    }
    internal sealed class SaveGate(Func<DbContext, bool> matches) : SaveChangesInterceptor
    {
        private readonly TaskCompletionSource _entered = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private int _calls;
        public Task Entered => _entered.Task.WaitAsync(TimeSpan.FromSeconds(15));
        public void Release() => _release.TrySetResult();

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (matches(eventData.Context!) && Interlocked.Increment(ref _calls) == 1)
            {
                _entered.TrySetResult();
                await _release.Task.WaitAsync(TimeSpan.FromSeconds(15), cancellationToken);
            }
            return result;
        }
    }

    internal sealed class FailNoticeInsert : DbCommandInterceptor
    {
        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("INSERT INTO public.\"Notifications\"", StringComparison.Ordinal)
                || command.CommandText.Contains("INSERT INTO \"Notifications\"", StringComparison.Ordinal))
            {
                throw new InvalidOperationException("Test notice insertion failure.");
            }
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }

    [SuppressMessage("Performance", "CA1812", Justification = "DispatchProxy instantiates this type at runtime.")]
    [SuppressMessage("Performance", "CA1852", Justification = "DispatchProxy subclasses this type at runtime.")]
    internal class RecordingPublishEndpoint : DispatchProxy
    {
        public ConcurrentQueue<object?> Published { get; } = new();

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.Name != "Publish")
            {
                throw new NotSupportedException($"Unexpected publish endpoint call: {targetMethod?.Name}");
            }
            Published.Enqueue(args?.FirstOrDefault());
            return Task.CompletedTask;
        }
    }

    internal sealed class FailAfterCommit : DbTransactionInterceptor
    {
        private int _commits;
        public int Commits => _commits;

        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default)
        {
            if (Interlocked.Increment(ref _commits) == 1)
            {
                throw new Npgsql.NpgsqlException("Synthetic transient failure after real COMMIT", new IOException());
            }
            return Task.CompletedTask;
        }
    }
}
