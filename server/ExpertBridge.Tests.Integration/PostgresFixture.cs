// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Data.Common;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Data.Interceptors;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Testcontainers.PostgreSql;

namespace ExpertBridge.Tests.Integration;

/// <summary>
///     Starts one PostgreSQL + pgvector container (same image family as the Aspire host) for the test collection
///     and applies all EF Core migrations to it.
/// </summary>
public sealed class PostgresFixture : IAsyncLifetime
{
    private readonly PostgreSqlContainer _container = new PostgreSqlBuilder("pgvector/pgvector:pg18").Build();

    /// <summary>Gets the connection string of the migrated test database.</summary>
    public string ConnectionString => _container.GetConnectionString();

    /// <inheritdoc />
    public async Task InitializeAsync()
    {
        await _container.StartAsync();
        await using var db = CreateContext();
        await db.Database.MigrateAsync();
    }

    /// <inheritdoc />
    public async Task DisposeAsync()
    {
        await _container.DisposeAsync();
    }

    /// <summary>
    ///     Creates a context configured like production (Npgsql + pgvector + soft-delete interceptor), optionally
    ///     recording every SQL command it executes.
    /// </summary>
    public ExpertBridgeDbContext CreateContext(SqlCommandRecorder? recorder = null)
    {
        var builder = new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(ConnectionString, o => o.UseVector())
            .AddInterceptors(new SoftDeleteInterceptor());

        if (recorder != null)
        {
            builder.AddInterceptors(recorder);
        }

        return new ExpertBridgeDbContext(builder.Options);
    }
}

/// <summary>Test collection that shares a single <see cref="PostgresFixture" />.</summary>
[CollectionDefinition(Name)]
public sealed class PostgresTestGroup : ICollectionFixture<PostgresFixture>
{
    /// <summary>The collection name.</summary>
    public const string Name = "Postgres";
}

/// <summary>Records the text of every SQL command executed through a context.</summary>
public sealed class SqlCommandRecorder : DbCommandInterceptor
{
    private readonly List<string> _commands = [];
    private readonly List<TimeSpan> _durations = [];

    /// <summary>Gets the recorded command texts, in execution order.</summary>
    public IReadOnlyList<string> Commands => _commands;

    /// <summary>Gets completed reader-command execution times (excluding client-side materialization).</summary>
    public IReadOnlyList<TimeSpan> Durations => _durations;

    /// <summary>Forgets every recorded command.</summary>
    public void Clear()
    {
        _commands.Clear();
        _durations.Clear();
    }

    /// <inheritdoc />
    public override InterceptionResult<DbDataReader> ReaderExecuting(
        DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result)
    {
        ArgumentNullException.ThrowIfNull(command);
        _commands.Add(command.CommandText);
        return base.ReaderExecuting(command, eventData, result);
    }

    /// <inheritdoc />
    public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);
        _commands.Add(command.CommandText);
        return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
    }

    /// <inheritdoc />
    public override ValueTask<DbDataReader> ReaderExecutedAsync(
        DbCommand command, CommandExecutedEventData eventData, DbDataReader result,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(eventData);
        _durations.Add(eventData.Duration);
        return base.ReaderExecutedAsync(command, eventData, result, cancellationToken);
    }

    /// <inheritdoc />
    public override InterceptionResult<object> ScalarExecuting(
        DbCommand command, CommandEventData eventData, InterceptionResult<object> result)
    {
        ArgumentNullException.ThrowIfNull(command);
        _commands.Add(command.CommandText);
        return base.ScalarExecuting(command, eventData, result);
    }

    /// <inheritdoc />
    public override ValueTask<InterceptionResult<object>> ScalarExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<object> result,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);
        _commands.Add(command.CommandText);
        return base.ScalarExecutingAsync(command, eventData, result, cancellationToken);
    }
}
