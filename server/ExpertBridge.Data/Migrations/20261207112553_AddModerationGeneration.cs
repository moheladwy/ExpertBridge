using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ExpertBridge.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddModerationGeneration : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<long>(
                name: "ModerationGeneration",
                table: "Posts",
                type: "bigint",
                nullable: false,
                defaultValue: 1L);

            migrationBuilder.AddColumn<long>(
                name: "ModerationGeneration",
                table: "Comments",
                type: "bigint",
                nullable: false,
                defaultValue: 1L);

            // Version the reviewed input even when a legacy writer uses bulk SQL. Background pipeline
            // flags and deletion itself aren't new input; bringing a hidden row back always is.
            migrationBuilder.Sql("""
                CREATE FUNCTION maintain_content_moderation_generation() RETURNS trigger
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

                    NEW."ModerationGeneration" := OLD."ModerationGeneration" + CASE WHEN input_changed OR
                        (NEW."Content", NEW."AuthorId", NEW."UpdatedAt")
                            IS DISTINCT FROM (OLD."Content", OLD."AuthorId", OLD."UpdatedAt") OR
                        (OLD."IsDeleted" AND NOT NEW."IsDeleted") THEN 1 ELSE 0 END;
                    RETURN NEW;
                END;
                $$;

                CREATE TRIGGER post_moderation_generation
                    BEFORE INSERT OR UPDATE ON "Posts"
                    FOR EACH ROW EXECUTE FUNCTION maintain_content_moderation_generation('post');
                CREATE TRIGGER comment_moderation_generation
                    BEFORE INSERT OR UPDATE ON "Comments"
                    FOR EACH ROW EXECUTE FUNCTION maintain_content_moderation_generation('comment');
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DROP TRIGGER comment_moderation_generation ON "Comments";
                DROP TRIGGER post_moderation_generation ON "Posts";
                DROP FUNCTION maintain_content_moderation_generation();
                """);

            migrationBuilder.DropColumn(
                name: "ModerationGeneration",
                table: "Posts");

            migrationBuilder.DropColumn(
                name: "ModerationGeneration",
                table: "Comments");
        }
    }
}
