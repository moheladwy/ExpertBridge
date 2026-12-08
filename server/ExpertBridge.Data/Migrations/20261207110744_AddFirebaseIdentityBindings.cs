using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ExpertBridge.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddFirebaseIdentityBindings : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            ArgumentNullException.ThrowIfNull(migrationBuilder);
            migrationBuilder.CreateTable(
                name: "FirebaseIdentityBindings",
                columns: table => new
                {
                    UserId = table.Column<string>(type: "character varying(450)", maxLength: 450, nullable: false),
                    Issuer = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: false, collation: "C"),
                    Subject = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: false, collation: "C")
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_FirebaseIdentityBindings", x => x.UserId);
                    table.CheckConstraint("CK_FirebaseIdentityBindings_Values", "btrim(\"Issuer\") <> '' AND btrim(\"Subject\") <> ''");
                    table.ForeignKey(
                        name: "FK_FirebaseIdentityBindings_Users_UserId",
                        column: x => x.UserId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_FirebaseIdentityBindings_Issuer_Subject",
                table: "FirebaseIdentityBindings",
                columns: new[] { "Issuer", "Subject" },
                unique: true);

            // Intentionally do not copy any legacy ProviderId or Email into this store.
            migrationBuilder.Sql("""
                CREATE FUNCTION reject_firebase_identity_binding_change() RETURNS trigger
                LANGUAGE plpgsql SET search_path = pg_catalog AS $$
                BEGIN
                    RAISE EXCEPTION 'Verified Firebase identity bindings are immutable' USING ERRCODE = '23514';
                END;
                $$;

                CREATE TRIGGER "TR_FirebaseIdentityBindings_Immutable"
                    BEFORE UPDATE OR DELETE ON "FirebaseIdentityBindings"
                    FOR EACH ROW EXECUTE FUNCTION reject_firebase_identity_binding_change();

                CREATE TRIGGER "TR_FirebaseIdentityBindings_NoTruncate"
                    BEFORE TRUNCATE ON "FirebaseIdentityBindings"
                    FOR EACH STATEMENT EXECUTE FUNCTION reject_firebase_identity_binding_change();
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            ArgumentNullException.ThrowIfNull(migrationBuilder);
            migrationBuilder.DropTable(
                name: "FirebaseIdentityBindings");
            migrationBuilder.Sql("DROP FUNCTION reject_firebase_identity_binding_change();");
        }
    }
}
