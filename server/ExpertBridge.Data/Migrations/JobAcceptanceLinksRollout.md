# Job acceptance link migration rollout

`20261206100000_AddJobAcceptanceLinks` now runs the status backfill, nullable-column additions, concurrent unique-index builds, `NOT VALID` foreign-key additions, and foreign-key validation as separate autocommit commands. The schema operations preserve valid indexes when resuming after a partial run, including when EF did not write the migration-history row. The migration stops with an explicit error if PostgreSQL left an invalid index during an interrupted concurrent build. In that case, have a database operator inspect the named indexes and the underlying cause, repair or remove **only** the invalid index, and retry the upgrade. Do not remove any valid unique index.

## Fresh databases

Run the normal EF migration upgrade. EF executes the safe migration implementation above. `CREATE INDEX CONCURRENTLY` is emitted outside an EF transaction, and the backfill does not share a transaction with schema DDL.

## Databases where this migration is already recorded

EF will not replay or replace a migration recorded in `__EFMigrationsHistory`. Do not delete the history row, edit the production database manually, or rerun the migration. The old implementation already added the columns, indexes, and validated foreign keys; the migration’s data normalization has also run. The updated implementation affects fresh upgrades and any interrupted, unrecorded application of this migration. Later EF upgrades continue from the recorded migration as usual.

Before a rollout, verify whether `20261206100000_AddJobAcceptanceLinks` is present in `__EFMigrationsHistory`. If present, proceed with the ordinary application upgrade. If absent, deploy the migration with the application version containing this safe implementation and let the normal migration runner apply it. No one-off production SQL is part of this sequence.
