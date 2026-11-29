#!/bin/sh
# W2.5 drill: snapshot one user volume to an S3 repo (local MinIO, not R2), restore it into a fresh
# volume, diff the two, and boot Hermes on the restored volume.
#   images/hermes-user/tests/restic-drill.sh [image]   (default hermes-user:dev)
# Creates and removes: network hc-drill, containers hc-drill-*, volumes hc-drill-src/dst.
set -eu
IMG="${1:-hermes-user:dev}"
MINIO="pgsty/minio@sha256:b6bfe7239bfc83fb90d31612d9704d86039dd714f7904b3f1ad68f211e602372"
INST="inst_drill"
# Throwaway credentials for the throwaway MinIO; generated per run, never reused.
MINIO_USER="drill$(od -An -N4 -tx4 /dev/urandom | tr -d ' ')"
MINIO_PASS="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
RESTIC_PW="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
REPO="s3:http://hc-drill-minio:9000/hermes-cloud-backups/users/$INST"

cleanup() {
    docker rm -f hc-drill-minio hc-drill-src hc-drill-dst >/dev/null 2>&1 || true
    docker volume rm hc-drill-src hc-drill-dst >/dev/null 2>&1 || true
    docker network rm hc-drill >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup
step() { printf '\n== %s\n' "$*"; }
renv() { echo "-e RESTIC_REPOSITORY=$REPO -e RESTIC_PASSWORD=$RESTIC_PW -e AWS_ACCESS_KEY_ID=$MINIO_USER -e AWS_SECRET_ACCESS_KEY=$MINIO_PASS -e HERMES_INSTANCE_ID=$INST"; }
wait_api() {
    i=0; while ! docker exec "$1" curl -fsS http://127.0.0.1:8642/health >/dev/null 2>&1; do
        i=$((i+1)); [ $i -gt 400 ] && { echo "API never came up on $1"; docker logs "$1" | tail -30; exit 1; }; sleep 0.5; done
}
api() {  # api CONTAINER METHOD PATH [JSON]
    docker exec -u hermes "$1" sh -c 'K=$(grep ^API_SERVER_KEY= /opt/data/.env | cut -d= -f2-); curl -fsS -X "$0" -H "Authorization: Bearer $K" -H "Content-Type: application/json" ${2:+-d "$2"} "http://127.0.0.1:8642$1"' "$2" "$3" "${4:-}"
}

step "MinIO ($MINIO)"
docker network create hc-drill >/dev/null
docker run -d --name hc-drill-minio --network hc-drill -e MINIO_ROOT_USER="$MINIO_USER" -e MINIO_ROOT_PASSWORD="$MINIO_PASS" \
    "$MINIO" server /data >/dev/null
i=0; until docker run --rm --network hc-drill --entrypoint curl "$IMG" -fsS -o /dev/null http://hc-drill-minio:9000/minio/health/live 2>/dev/null; do
    i=$((i+1)); [ $i -gt 30 ] && { echo "minio not up"; exit 1; }; sleep 1; done

step "boot a real instance on volume hc-drill-src and create user state"
docker run -d --name hc-drill-src --network hc-drill -v hc-drill-src:/opt/data -e HERMES_INSTANCE_ID=$INST "$IMG" >/dev/null
wait_api hc-drill-src
SID=$(api hc-drill-src POST /api/sessions '{"title":"restic-drill-marker"}' | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("id") or d.get("session",{}).get("id"))')
echo "marker session: $SID"
docker exec -u hermes hc-drill-src sh -c '
  mkdir -p /opt/data/workspaces/demo /opt/data/memories &&
  echo "print(\"hello from the drill\")" > /opt/data/workspaces/demo/app.py &&
  echo "Alex prefers metric units." >> /opt/data/memories/drill.md &&
  head -c 3000000 /dev/urandom > /opt/data/workspaces/demo/blob.bin &&
  mkdir -p /opt/data/cache && echo junk > /opt/data/cache/excluded.txt'

step "live snapshot (in-container, Hermes running) via hermes-backup"
# shellcheck disable=SC2046
docker exec -u hermes $(renv) -e HERMES_BACKUP_REASON=flush hc-drill-src hermes-backup backup

step "stop the instance (SIGTERM path: checkpoint + final report), then sidecar snapshot of the stopped volume"
docker stop -t 70 hc-drill-src >/dev/null
docker logs hc-drill-src 2>&1 | grep -E 'shutdown: done' | tail -1
# shellcheck disable=SC2046
docker run --rm --network hc-drill -v hc-drill-src:/opt/data -u hermes $(renv) -e HERMES_BACKUP_REASON=sleep \
    --entrypoint hermes-backup "$IMG" backup
# shellcheck disable=SC2046
docker run --rm --network hc-drill $(renv) --entrypoint hermes-backup "$IMG" snapshots

step "restore latest into an empty volume hc-drill-dst (sidecar, Hermes not running)"
# shellcheck disable=SC2046
docker run --rm --network hc-drill -v hc-drill-dst:/opt/data $(renv) --entrypoint hermes-restore "$IMG" latest

step "diff source vs restored"
docker run --rm -v hc-drill-src:/src:ro -v hc-drill-dst:/dst:ro --entrypoint /opt/hermes/.venv/bin/python "$IMG" -c '
import hashlib, os, sqlite3, sys, fnmatch
EXCL = ["cache/*", "image_cache/*", "audio_cache/*", "logs/*", ".cache/*", "home/.cache/*", "*.db-wal", "*.db-shm", "*.lock", "*.pid", "*.sock", ".hermes-cloud/dbsnap/*"]
def tree(root):
    out = {}
    for d, _, files in os.walk(root):
        for f in files:
            p = os.path.join(d, f); rel = os.path.relpath(p, root)
            if any(fnmatch.fnmatch(rel, e) for e in EXCL) or os.path.islink(p):
                continue
            out[rel] = p
    return out
src, dst = tree("/src"), tree("/dst")
missing = sorted(set(src) - set(dst)); extra = sorted(set(dst) - set(src))
diff_files, dbs = [], []
for rel in sorted(set(src) & set(dst)):
    if rel.endswith(".db"):
        a = sqlite3.connect(f"file:{src[rel]}?mode=ro&immutable=1", uri=True); b = sqlite3.connect(f"file:{dst[rel]}?mode=ro&immutable=1", uri=True)
        same = list(a.iterdump()) == list(b.iterdump()); dbs.append((rel, same))
        if not same: diff_files.append(rel)
        continue
    h = lambda p: hashlib.sha256(open(p, "rb").read()).hexdigest()
    if h(src[rel]) != h(dst[rel]): diff_files.append(rel)
print(f"files compared: {len(set(src) & set(dst))}  missing-in-restore: {len(missing)}  extra: {len(extra)}  differing: {len(diff_files)}")
lab = {True: "same", False: "DIFF"}
print("sqlite logical dumps:", ", ".join(f"{r}={lab[s]}" for r, s in dbs))
for x in missing[:20]: print("  missing:", x)
for x in diff_files[:20]: print("  differs:", x)
print("excluded cache file restored?", os.path.exists("/dst/cache/excluded.txt"))
sys.exit(1 if (missing or diff_files or extra) else 0)
'

step "boot Hermes on the restored volume and read the marker back"
docker run -d --name hc-drill-dst --network hc-drill -v hc-drill-dst:/opt/data -e HERMES_INSTANCE_ID=$INST "$IMG" >/dev/null
wait_api hc-drill-dst
api hc-drill-dst GET "/api/sessions/$SID" | python3 -c 'import json,sys; d=json.load(sys.stdin); s=d.get("session",d); print("restored session:", s.get("id"), s.get("title"))'
docker exec hc-drill-dst cat /opt/data/memories/drill.md
echo; echo "DRILL OK"
