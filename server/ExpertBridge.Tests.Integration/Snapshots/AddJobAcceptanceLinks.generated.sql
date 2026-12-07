UPDATE "Jobs"
SET "Status" = 'Accepted'
WHERE "Status" = 'Offered'
    AND "StartedAt" IS NOT NULL
    AND "EndedAt" IS NULL
    AND NOT "IsCompleted"
    AND NOT "IsDeleted";

ALTER TABLE "JobApplications" ADD COLUMN IF NOT EXISTS "JobId" character varying(450);
ALTER TABLE "JobOffers" ADD COLUMN IF NOT EXISTS "JobId" character varying(450);

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "IX_JobApplications_JobId" ON "JobApplications" ("JobId");

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "IX_JobOffers_JobId" ON "JobOffers" ("JobId");

DO $$ BEGIN
    IF (SELECT count(*) FROM pg_index
        WHERE indexrelid IN ('"IX_JobApplications_JobId"'::regclass, '"IX_JobOffers_JobId"'::regclass)
            AND indisvalid AND indisunique) <> 2 THEN
        RAISE EXCEPTION 'A job acceptance index is invalid; see JobAcceptanceLinksRollout.md before retrying';
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"JobApplications"'::regclass AND conname = 'FK_JobApplications_Jobs_JobId') THEN
        ALTER TABLE "JobApplications" ADD CONSTRAINT "FK_JobApplications_Jobs_JobId"
            FOREIGN KEY ("JobId") REFERENCES "Jobs" ("Id") ON DELETE RESTRICT NOT VALID;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"JobOffers"'::regclass AND conname = 'FK_JobOffers_Jobs_JobId') THEN
        ALTER TABLE "JobOffers" ADD CONSTRAINT "FK_JobOffers_Jobs_JobId"
            FOREIGN KEY ("JobId") REFERENCES "Jobs" ("Id") ON DELETE RESTRICT NOT VALID;
    END IF;
END $$;

DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"JobApplications"'::regclass AND conname = 'FK_JobApplications_Jobs_JobId' AND NOT convalidated) THEN
        ALTER TABLE "JobApplications" VALIDATE CONSTRAINT "FK_JobApplications_Jobs_JobId";
    END IF;
END $$;

DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"JobOffers"'::regclass AND conname = 'FK_JobOffers_Jobs_JobId' AND NOT convalidated) THEN
        ALTER TABLE "JobOffers" VALIDATE CONSTRAINT "FK_JobOffers_Jobs_JobId";
    END IF;
END $$;

INSERT INTO "__EFMigrationsHistory" ("MigrationId", "ProductVersion")
VALUES ('20261206100000_AddJobAcceptanceLinks', '10.0.8');