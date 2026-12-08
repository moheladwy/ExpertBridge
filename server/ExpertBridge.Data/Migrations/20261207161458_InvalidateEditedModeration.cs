using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace ExpertBridge.Data.Migrations;

[DbContext(typeof(ExpertBridgeDbContext))]
[Migration("20261207161458_InvalidateEditedModeration")]
public sealed class InvalidateEditedModeration : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql(GenerationFunction(true));

    protected override void Down(MigrationBuilder migrationBuilder) => migrationBuilder.Sql(GenerationFunction(false));

    private static string GenerationFunction(bool invalidate) => $$"""
        CREATE OR REPLACE FUNCTION maintain_content_moderation_generation() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        DECLARE input_changed boolean;
        BEGIN
            IF TG_OP = 'INSERT' THEN
                NEW."ModerationGeneration" := 1;
                RETURN NEW;
            END IF;

            IF TG_ARGV[0] = 'post' THEN
                input_changed := NEW."Title" IS DISTINCT FROM OLD."Title";
            ELSE
                input_changed := (NEW."PostId", NEW."JobPostingId", NEW."ParentCommentId")
                    IS DISTINCT FROM (OLD."PostId", OLD."JobPostingId", OLD."ParentCommentId");
            END IF;
            input_changed := input_changed OR (NEW."Content", NEW."AuthorId", NEW."UpdatedAt")
                IS DISTINCT FROM (OLD."Content", OLD."AuthorId", OLD."UpdatedAt");

            -- Restore increments the generation but does not invalidate flags or rewrite derived data.
            IF {{(invalidate ? "input_changed" : "false")}} THEN
                NEW."IsProcessed" := false;
                NEW."IsSafeContent" := false;
                IF TG_ARGV[0] = 'post' THEN
                    NEW."IsTagged" := false;
                    NEW."Embedding" := NULL;
                END IF;
            END IF;
            NEW."ModerationGeneration" := OLD."ModerationGeneration" + CASE WHEN input_changed OR
                (OLD."IsDeleted" AND NOT NEW."IsDeleted") THEN 1 ELSE 0 END;
            RETURN NEW;
        END;
        $$;
        """;
}
