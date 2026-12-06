#!/usr/bin/env bash
# RC4-15 BACKUP -> RESTORE -> JOURNEY-REPLAY PROOF — area #90's
# closing leg and the replay of #79 on the RC4 candidate, following
# the transport pattern RC4-02 established (the shipped operational
# scripts shell out to `docker compose exec`; no Docker daemon exists
# on this rig, so host pg_dump/tar produce the components with the
# operational script's format, and the manifest/checksum code is the
# product's own src/modules/operations/backup.ts, used unmodified via
# tests/rc3-05/backup-bundle.ts).
#
# Flow (all destructive work happens ONLY in the rc415_source scratch
# database and a scratch work dir):
#   1. Source install: scratch DB rc415_source is migrated and
#      fixture-seeded; src/scripts/rc415-journey-snapshot.ts then runs
#      a real creator journey on it (author -> review -> publish) and
#      snapshots the sentinels.
#   2. Backup set: tests/rc3-05/backup-bundle.ts produces
#      database.dump + media.tar.gz + a verified operational manifest.
#   3. WIPE: the source database is DROPPED and the media directory
#      deleted — the install ceases to exist.
#   4. Restore: a fresh empty rc415_source is created and restored
#      from the backup set alone (pg_restore --no-owner, media untar),
#      mirroring src/scripts/operational-restore.ts's restore steps.
#   5. Verify + replay: tests/integration/
#      rc415-restore-replay.integration.test.ts runs against the
#      restored install and asserts the snapshot sentinels AND that
#      the journey article is still published and publicly readable.
#
# Verdict line at the end: RC415_JOURNEY_RESTORE_PROOF: PASS only
# when every step succeeded (set -e aborts before it otherwise).
#
# Run: bash scripts/rc415-journey-restore-proof.sh
# (via bash explicitly, so the proof never depends on the file's
# executable bit surviving transport — see the RC4-02 script's note.)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"
ENV_FILE="${RC415_ENV:-$HOME/workspace/rc3-wave3-logs/rc415-env.local}"
WORK="${RC415_WORK:-/tmp/rc415-journey-restore-proof}"
MEDIA="$WORK/media"
mkdir -p "$WORK/backups"

env_value() { grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2-; }
BASE_URL="$(env_value DATABASE_URL)"
SOURCE_URL="${BASE_URL%/*}/rc415_source"
BUILD_SHA="$(git rev-parse HEAD)"

# Scratch env: same credentials/secrets as the acceptance env, pointed
# at the scratch database and scratch media dir.
sed -e "s|\(://[^/]*/\)[A-Za-z0-9_]*|\1rc415_source|" \
    -e "s|^UPGRADE_MIGRATION_DATABASE_URL=.*|UPGRADE_MIGRATION_DATABASE_URL=$SOURCE_URL|" \
    "$ENV_FILE" > "$WORK/source.env"
printf 'MEDIA_DIR=%s\nRC415_FIXTURE=%s\n' "$MEDIA" "$WORK/fixture.json" >> "$WORK/source.env"

drop_scratch() { # $1 = db name — terminate lingering backends first
  sudo -u postgres psql -qc "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$1'" >/dev/null
  sudo -u postgres psql -qc "DROP DATABASE IF EXISTS $1"
  sudo -u postgres psql -qc "CREATE DATABASE $1 OWNER renegade"
}

echo "== [1/5] source install: migrate + seed + journey snapshot (rc415_source) =="
drop_scratch rc415_source
mkdir -p "$MEDIA"
python3 "$HOME/workspace/with-env.py" "$WORK/source.env" \
  node_modules/.bin/tsx src/scripts/rc415-migrate-scratch.ts
python3 "$HOME/workspace/with-env.py" "$WORK/source.env" \
  env ALLOW_FIXTURE_SEED=true npm run db:seed
python3 "$HOME/workspace/with-env.py" "$WORK/source.env" \
  node_modules/.bin/tsx src/scripts/rc415-journey-snapshot.ts

echo "== [2/5] backup set: pg_dump + media tar + verified operational manifest =="
DATABASE_URL="$SOURCE_URL" MEDIA_DIR="$MEDIA" \
APP_VERSION="rc415-proof" BUILD_SHA="$BUILD_SHA" \
RC305_BACKUP_PARENT="$WORK/backups" RC305_TIMING_OUT="$WORK/timing.json" \
  node_modules/.bin/tsx tests/rc3-05/backup-bundle.ts
BACKUP_DIR="$(ls -d "$WORK/backups"/renegade-backup-* | tail -1)"
echo "backup set: $BACKUP_DIR"

echo "== [3/5] WIPE: drop the source database and delete the media directory =="
sudo -u postgres psql -qc "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'rc415_source'" >/dev/null
sudo -u postgres psql -qc "DROP DATABASE rc415_source"
rm -rf "$MEDIA"

echo "== [4/5] restore from the backup set alone =="
sudo -u postgres psql -qc "CREATE DATABASE rc415_source OWNER renegade"
pg_restore --no-owner --no-privileges --dbname="$SOURCE_URL" "$BACKUP_DIR/database.dump"
mkdir -p "$MEDIA"
tar -xzf "$BACKUP_DIR/media.tar.gz" -C "$MEDIA"

echo "== [5/5] verify the restored install and replay the journey =="
python3 "$HOME/workspace/with-env.py" "$WORK/source.env" \
  node_modules/.bin/vitest run tests/integration/rc415-restore-replay.integration.test.ts

echo "RC415_JOURNEY_RESTORE_PROOF: PASS"
