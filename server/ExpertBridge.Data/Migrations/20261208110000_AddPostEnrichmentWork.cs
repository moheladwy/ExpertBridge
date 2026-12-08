using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace ExpertBridge.Data.Migrations;

[DbContext(typeof(ExpertBridgeDbContext))]
[Migration("20261208110000_AddPostEnrichmentWork")]
public sealed class AddPostEnrichmentWork : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        CREATE TABLE "PostEnrichmentWork" (
            "PostId" varchar(450) NOT NULL,
            "Generation" bigint NOT NULL,
            "Kind" integer NOT NULL,
            "RestoreEventId" uuid NULL,
            "LeaseToken" uuid NULL,
            "AvailableAt" timestamptz NULL,
            "CompletedAt" timestamptz NULL,
            CONSTRAINT "PK_PostEnrichmentWork" PRIMARY KEY ("PostId", "Generation", "Kind"),
            CONSTRAINT "FK_PostEnrichmentWork_ContentDeletionAuditEvents_RestoreEventId"
                FOREIGN KEY ("RestoreEventId") REFERENCES "ContentDeletionAuditEvents" ("Id") ON DELETE RESTRICT,
            CONSTRAINT "CK_PostEnrichmentWork_Shape" CHECK (
                "Generation" > 0 AND "Kind" IN (1, 2) AND
                (("CompletedAt" IS NULL AND "AvailableAt" IS NOT NULL) OR
                 ("CompletedAt" IS NOT NULL AND "AvailableAt" IS NULL AND "LeaseToken" IS NULL)))
        );
        CREATE INDEX "IX_PostEnrichmentWork_Pending" ON "PostEnrichmentWork"
            ("AvailableAt", "PostId", "Generation", "Kind") WHERE "CompletedAt" IS NULL;
        CREATE INDEX "IX_PostEnrichmentWork_RestoreEventId" ON "PostEnrichmentWork" ("RestoreEventId");

        -- Carry forward only committed, exact-generation clean Post receipts, not legacy processed flags.
        INSERT INTO "PostEnrichmentWork" ("PostId", "Generation", "Kind", "AvailableAt")
        SELECT p."Id", p."ModerationGeneration", k.kind, CURRENT_TIMESTAMP
        FROM "AiModerationDecisions" d JOIN "Posts" p ON p."Id" = d."TargetId" AND p."ModerationGeneration" = d."Generation"
        CROSS JOIN (VALUES (1), (2)) AS k(kind)
        WHERE d."TargetKind" = 1 AND d."CleanFollowUpPending" AND d."DeletionEventId" IS NULL
          AND NOT p."IsDeleted" AND p."IsProcessed" AND p."IsSafeContent"
          AND ((k.kind = 1 AND NOT p."IsTagged") OR (k.kind = 2 AND p."Embedding" IS NULL));
        """);

    protected override void Down(MigrationBuilder migrationBuilder) => migrationBuilder.DropTable("PostEnrichmentWork");
}
