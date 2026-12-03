// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ExpertBridge.Data.Migrations
{
    /// <summary>
    ///     Data-only migration: makes every reply belong to the same post / job posting as the top-level comment of
    ///     its thread.
    /// </summary>
    /// <remarks>
    ///     Comment creation used to accept a reply whose PostId/JobPostingId differed from its parent's. The old read
    ///     path loaded replies through ParentCommentId, so such replies were shown under the parent's post. Comments
    ///     are now loaded per post/job posting, so this aligns existing rows with the thread they were displayed in.
    ///     Creation now rejects mismatches. No schema or model change; Down is a no-op because the original values
    ///     are not recoverable.
    /// </remarks>
    [DbContext(typeof(ExpertBridgeDbContext))]
    [Migration("20261203160000_AlignReplyOwnershipWithThreadRoot")]
    public partial class AlignReplyOwnershipWithThreadRoot : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            ArgumentNullException.ThrowIfNull(migrationBuilder);

            // Walks down from each top-level comment, so replies in a parent cycle or under a missing parent are
            // never reached (and the recursion always terminates).
            migrationBuilder.Sql(
                """
                WITH RECURSIVE thread AS (
                    SELECT "Id", "PostId", "JobPostingId"
                    FROM "Comments"
                    WHERE "ParentCommentId" IS NULL
                    UNION ALL
                    SELECT child."Id", thread."PostId", thread."JobPostingId"
                    FROM "Comments" AS child
                    INNER JOIN thread ON child."ParentCommentId" = thread."Id"
                )
                UPDATE "Comments" AS c
                SET "PostId" = thread."PostId",
                    "JobPostingId" = thread."JobPostingId"
                FROM thread
                WHERE c."Id" = thread."Id"
                  AND (c."PostId" IS DISTINCT FROM thread."PostId"
                       OR c."JobPostingId" IS DISTINCT FROM thread."JobPostingId");
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Irreversible data repair; intentionally empty.
        }
    }
}
