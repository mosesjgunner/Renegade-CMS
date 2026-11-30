#!/usr/bin/env bash
# RC4-02 BACKUP/RESTORE ROUND-TRIP PROOF — the durability spine's
# re-proof of area #79 on the RC4 candidate, following the transport
# pattern RC3-05 established (the shipped operational scripts shell
# out to `docker compose exec`; no Docker daemon exists on this rig,
# so host pg_dump/tar produce the components with the operational
# script's format, and the manifest/checksum code is the product's
# own src/modules/operations/backup.ts, used unmodified via
# tests/rc3-05/backup-bundle.ts).
#
# Flow (all destructive work happens ONLY in the rc402_source scratch
# database and a scratch work dir):
#   1. Source install: scratch DB rc402_source is migrated and
#      fixture-seeded; a snapshot records sentinel counts/records and
#      writes a sentinel media file (src/scripts/rc402-snapshot.ts).
#   2. Backup set: tests/rc3-05/backup-bundle.ts produces
#      database.dump + media.tar.gz + a verified operational manifest.
#   3. WIPE: the source database is DROPPED and the media directory
#      deleted — the install ceases to exist.
#   4. Restore: a fresh empty rc402_source is created and restored
#      from the backup set alone (pg_restore --no-owner, media untar),
#      mirroring src/scripts/operational-restore.ts's restore steps.
#   5. Verify: tests/integration/rc402-backup-restore.integration
#      .test.ts runs against the restored install and asserts the
#      snapshot sentinels (counts, member, content + hero media,
#      media file bytes).
#
# Verdict line at the end: RC402_BACKUP_RESTORE_PROOF: PASS only when
# every step succeeded (set -e aborts before it otherwise).
#
# Run: bash scripts/rc402-backup-restore-proof.sh
# (via bash explicitly, so the proof never depends on the file's
# executable bit surviving transport — a connector snapshot push
# dropped the bit once, on PR #161; RC4-03 also restores the bit.)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${RC402_ENV:-$HOME/workspace/gui01b-logs/rc318-env.local}"
WORK="${RC402_WORK:-/tmp/rc402-backup-restore-proof}"
MEDIA="$WORK/media"
mkdir -p "$WORK/backups"

env_value() { grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2-; }
BASE_URL="$(env_value DATABASE_URL)"
SOURCE_URL="${BASE_URL%/*}/rc402_source"
BUILD_SHA="$(git rev-parse HEAD)"

# Scratch env: same credentials/secrets as the acceptance env, pointed
# at the scratch database and scratch media dir.
sed -e "s|\(://[^/]*/\)[A-Za-z0-9_]*|\1rc402_source|" \
    -e "s|^UPGRADE_MIGRATION_DATABASE_URL=.*|UPGRADE_MIGRATION_DATABASE_URL=$SOURCE_URL|" \
    "$ENV_FILE" > "$WORK/source.env"
printf 'MEDIA_DIR=%s\nRC402_FIXTURE=%s\n' "$MEDIA" "$WORK/fixture.json" >> "$WORK/source.env"

drop_scratch() { # $1 = db name — terminate lingering backends first
  sudo -u postgres psql -qc "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$1'" >/dev/null
  sudo -u postgres psql -qc "DROP DATABASE IF EXISTS $1"
  sudo -u postgres psql -qc "CREATE DATABASE $1 OWNER renegade"
}

echo "== [1/5] source install: migrate + seed + snapshot (rc402_source) =="
drop_scratch rc402_source
mkdir -p "$MEDIA"
python3 "$HOME/workspace/with-env.py" "$WORK/source.env" \
  node_modules/.bin/tsx src/scripts/rc402-migrate-scratch.ts
python3 "$HOME/workspace/with-env.py" "$WORK/source.env" \
  env ALLOW_FIXTURE_SEED=true npm run db:seed
python3 "$HOME/workspace/with-env.py" "$WORK/source.env" \
  node_modules/.bin/tsx src/scripts/rc402-snapshot.ts

echo "== [2/5] backup set: pg_dump + media tar + verified operational manifest =="
DATABASE_URL="$SOURCE_URL" MEDIA_DIR="$MEDIA" \
APP_VERSION="rc402-proof" BUILD_SHA="$BUILD_SHA" \
RC305_BACKUP_PARENT="$WORK/backups" RC305_TIMING_OUT="$WORK/timing.json" \
  node_modules/.bin/tsx tests/rc3-05/backup-bundle.ts
BACKUP_DIR="$(ls -d "$WORK/backups"/renegade-backup-* | tail -1)"
echo "backup set: $BACKUP_DIR"

echo "== [3/5] WIPE: drop the source database and delete the media directory =="
sudo -u postgres psql -qc "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'rc402_source'" >/dev/null
sudo -u postgres psql -qc "DROP DATABASE rc402_source"
rm -rf "$MEDIA"

echo "== [4/5] restore from the backup set alone =="
sudo -u postgres psql -qc "CREATE DATABASE rc402_source OWNER renegade"
pg_restore --no-owner --no-privileges --dbname="$SOURCE_URL" "$BACKUP_DIR/database.dump"
mkdir -p "$MEDIA"
tar -xzf "$BACKUP_DIR/media.tar.gz" -C "$MEDIA"

echo "== [5/5] verify the restored install against the snapshot =="
python3 "$HOME/workspace/with-env.py" "$WORK/source.env" \
  node_modules/.bin/vitest run tests/integration/rc402-backup-restore.integration.test.ts

echo "RC402_BACKUP_RESTORE_PROOF: PASS"
