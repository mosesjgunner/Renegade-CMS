#!/usr/bin/env bash
# HARD-09 DISASTER-RECOVERY PROOF — the plan §HARD-09 re-proof on the
# current tree, following the transport pattern RC4-02 established
# (the shipped operational restore script shells out to
# `docker compose`; no Docker daemon exists on this rig, so host
# pg_restore/tar perform the restore steps the script performs,
# while the BACKUP is produced by the shipped host-native flow
# itself — src/modules/operations/backup-job.ts, the exact runner
# the in-product operations-backup job executes).
#
# Flow (all destructive work happens ONLY in the hard09_source /
# hard09_restore scratch databases and a scratch work dir):
#   1. Source install: scratch DB hard09_source is migrated and
#      fixture-seeded; a snapshot records sentinel records and a
#      full-table fidelity map (src/scripts/hard09-snapshot.ts).
#   2. Backup set: the shipped host-native operational backup flow
#      produces database.dump + media.tar.gz + a verified
#      operational manifest (src/scripts/hard09-backup.ts).
#   3. WIPE: the source database is DROPPED and the media directory
#      deleted — the install ceases to exist.
#   4. Restore: a fresh empty hard09_restore database + empty media
#      directory are restored from the backup set alone
#      (pg_restore --no-owner, media untar), mirroring
#      src/scripts/operational-restore.ts's restore steps.
#   5. Verify: tests/integration/hard09-restore-verify.integration
#      .test.ts runs against the restored install and asserts the
#      snapshot sentinels and the full-table fidelity map.
#
# Verdict line at the end: HARD09_DR_PROOF: PASS only when every
# step succeeded (set -e aborts before it otherwise).
#
# Run: bash scripts/hard09-dr-proof.sh
# (via bash explicitly, so the proof never depends on the file's
# executable bit surviving transport.)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${HARD09_ENV:-$HOME/workspace/18b-mig.env}"
WORK="${HARD09_WORK:-/tmp/hard09-dr-proof}"
MEDIA="$WORK/media"
RESTORE_MEDIA="$WORK/restore-media"
mkdir -p "$WORK/backups"

env_value() { grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2-; }
BASE_URL="$(env_value DATABASE_URL)"
SOURCE_URL="${BASE_URL%/*}/hard09_source"
RESTORE_URL="${BASE_URL%/*}/hard09_restore"
BUILD_SHA="$(git rev-parse HEAD)"

sed -e "s|\(://[^/]*/\)[A-Za-z0-9_]*|\1hard09_source|" \
    -e "s|^UPGRADE_MIGRATION_DATABASE_URL=.*|UPGRADE_MIGRATION_DATABASE_URL=$SOURCE_URL|" \
    "$ENV_FILE" > "$WORK/source.env"
printf 'MEDIA_DIR=%s\nHARD09_FIXTURE=%s\nRENEGADE_MODULES=all\n' "$MEDIA" "$WORK/fixture.json" >> "$WORK/source.env"

sed -e "s|\(://[^/]*/\)[A-Za-z0-9_]*|\1hard09_restore|" \
    -e "s|^UPGRADE_MIGRATION_DATABASE_URL=.*|UPGRADE_MIGRATION_DATABASE_URL=$RESTORE_URL|" \
    "$ENV_FILE" > "$WORK/restore.env"
printf 'MEDIA_DIR=%s\nHARD09_FIXTURE=%s\nRENEGADE_MODULES=all\n' "$RESTORE_MEDIA" "$WORK/fixture.json" >> "$WORK/restore.env"

drop_scratch() { # $1 = db name — terminate lingering backends first
  sudo -u postgres psql -qc "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$1'" >/dev/null
  sudo -u postgres psql -qc "DROP DATABASE IF EXISTS $1"
  sudo -u postgres psql -qc "CREATE DATABASE $1 OWNER renegade"
}

echo "== [1/5] source install: migrate + seed + snapshot (hard09_source) =="
drop_scratch hard09_source
drop_scratch hard09_restore
mkdir -p "$MEDIA"
python3 "$HOME/workspace/with-env.py" "$WORK/source.env" \
  node_modules/.bin/tsx src/scripts/hard09-migrate-scratch.ts
python3 "$HOME/workspace/with-env.py" "$WORK/source.env" \
  env ALLOW_FIXTURE_SEED=true npm run db:seed
python3 "$HOME/workspace/with-env.py" "$WORK/source.env" \
  node_modules/.bin/tsx src/scripts/hard09-snapshot.ts

echo "== [2/5] backup set: shipped host-native operational backup flow =="
DATABASE_URL="$SOURCE_URL" MEDIA_DIR="$MEDIA" \
APP_VERSION="hard09-proof" BUILD_SHA="$BUILD_SHA" \
HARD09_BACKUP_PARENT="$WORK/backups" HARD09_TIMING_OUT="$WORK/timing.json" \
  node_modules/.bin/tsx src/scripts/hard09-backup.ts
BACKUP_DIR="$(ls -d "$WORK/backups"/renegade-backup-* | tail -1)"
echo "backup set: $BACKUP_DIR"

echo "== [3/5] WIPE: drop the source database and delete the media directory =="
sudo -u postgres psql -qc "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'hard09_source'" >/dev/null
sudo -u postgres psql -qc "DROP DATABASE hard09_source"
rm -rf "$MEDIA"

echo "== [4/5] restore from the backup set alone (into hard09_restore) =="
pg_restore --no-owner --no-privileges --dbname="$RESTORE_URL" "$BACKUP_DIR/database.dump"
mkdir -p "$RESTORE_MEDIA"
tar -xzf "$BACKUP_DIR/media.tar.gz" -C "$RESTORE_MEDIA"

echo "== [5/5] verify the restored install against the snapshot =="
python3 "$HOME/workspace/with-env.py" "$WORK/restore.env" \
  node_modules/.bin/vitest run tests/integration/hard09-restore-verify.integration.test.ts

echo "HARD09_DR_PROOF: PASS"
