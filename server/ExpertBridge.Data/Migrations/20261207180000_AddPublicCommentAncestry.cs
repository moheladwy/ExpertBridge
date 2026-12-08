using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace ExpertBridge.Data.Migrations;

[DbContext(typeof(ExpertBridgeDbContext))]
[Migration("20261207180000_AddPublicCommentAncestry")]
public sealed class AddPublicCommentAncestry : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        CREATE FUNCTION public.has_public_comment_ancestry(parent_id text, post_id text, job_id text)
        RETURNS boolean LANGUAGE sql STABLE AS $$
            WITH RECURSIVE eligible AS NOT MATERIALIZED (
                SELECT c."Id", c."ParentCommentId"
                FROM public."Comments" c
                JOIN public."Profiles" p ON p."Id" = c."AuthorId"
                JOIN public."Users" u ON u."Id" = p."UserId"
                WHERE NOT c."IsDeleted" AND NOT p."IsDeleted" AND NOT u."IsDeleted"
                  AND NOT p."IsBanned" AND NOT u."IsBanned"
                  AND c."PostId" IS NOT DISTINCT FROM post_id
                  AND c."JobPostingId" IS NOT DISTINCT FROM job_id
            ), ancestry AS (
                SELECT e.* FROM eligible e WHERE e."Id" = parent_id
                UNION -- Distinct by immutable ID and its one parent: a cycle cannot keep recursing.
                SELECT e.* FROM ancestry a JOIN eligible e ON e."Id" = a."ParentCommentId"
            )
            SELECT EXISTS (SELECT FROM ancestry WHERE "ParentCommentId" IS NULL);
        $$;
        """);

    protected override void Down(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        DROP FUNCTION public.has_public_comment_ancestry(text, text, text);
        """);
}