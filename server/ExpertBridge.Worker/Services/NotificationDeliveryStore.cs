// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Data;
using System.Data.Common;
using ExpertBridge.Core.Entities.Notifications;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;

namespace ExpertBridge.Worker.Services;

/// <summary>Claims broker ordinals and saves the corresponding inbox rows in one PostgreSQL transaction.</summary>
public sealed class NotificationDeliveryStore(IDbContextFactory<ExpertBridgeDbContext> contexts)
{
    /// <summary>Returns only rows whose insert this attempt successfully committed.</summary>
    internal async Task<IReadOnlyList<Notification>> PersistAsync(Guid brokerMessageId,
        Notification[] notifications, CancellationToken cancellationToken)
    {
        await using var strategyDb = await contexts.CreateDbContextAsync(cancellationToken);
        return await strategyDb.Database.CreateExecutionStrategy().ExecuteAsync(async ct =>
        {
            // On an ambiguous successful COMMIT the new attempt finds the receipts and returns no rows to fan out.
            await using var db = await contexts.CreateDbContextAsync(ct);
            await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
            var claimed = await ClaimAsync(db, transaction, brokerMessageId, notifications.Length, ct);
            if (claimed.Count == 0)
            {
                return Array.Empty<Notification>();
            }

            // RETURNING order isn't an SQL guarantee. Preserve the original envelope order for fanout.
            claimed.Sort();
            var rows = claimed.Select(ordinal => notifications[ordinal]).ToArray();
            db.Notifications.AddRange(rows);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return rows;
        }, cancellationToken);
    }

    private static async Task<List<int>> ClaimAsync(ExpertBridgeDbContext db, IDbContextTransaction transaction,
        Guid brokerMessageId, int count, CancellationToken cancellationToken)
    {
        await using var command = db.Database.GetDbConnection().CreateCommand();
        command.Transaction = transaction.GetDbTransaction();
        command.CommandText = """
            INSERT INTO public."NotificationDeliveryReceipts" ("BrokerMessageId", "ItemOrdinal")
            SELECT @messageId, ordinal FROM generate_series(0, @count - 1) AS ordinal ORDER BY ordinal
            ON CONFLICT ("BrokerMessageId", "ItemOrdinal") DO NOTHING
            RETURNING "ItemOrdinal"
            """;
        AddParameter(command, "messageId", DbType.Guid, brokerMessageId);
        AddParameter(command, "count", DbType.Int32, count);
        var claims = new List<int>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            claims.Add(reader.GetInt32(0));
        }

        return claims;
    }

    private static void AddParameter(DbCommand command, string name, DbType type, object value)
    {
        var parameter = command.CreateParameter();
        parameter.ParameterName = name;
        parameter.DbType = type;
        parameter.Value = value;
        command.Parameters.Add(parameter);
    }
}
