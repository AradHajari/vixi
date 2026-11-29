# Backup and restore

`./vixi-ctl.sh backup` stops control, the edge and the sandboxes for a moment. It saves both databases, uploaded files,
every user's data volume and `.env`, then starts the services again. `./vixi-ctl.sh upgrade` runs it first and stops if it
fails. A backup with no `COMPLETE` file did not finish. Do not use it.

The backup holds every secret. Store it encrypted and away from the server. Without `.env`, saved connections and provider
keys cannot be decrypted. Redis is not saved: it holds only short-lived state.

## Restore

Restore onto an empty install of the same version, with no `postgres`, `blobs` or `hermes-user-*` volumes for it:

```sh
B=/path/to/backup
./install.sh --no-start --non-interactive   # only to download the kit and images
install -m 600 "$B/env" .env                # then use the old secrets
./vixi-ctl.sh compose up -d --wait postgres
./vixi-ctl.sh compose exec -T postgres pg_restore -U vixi -d "$(sed -n 's/^POSTGRES_DB=//p' .env)" --clean --if-exists < "$B/vixi.dump"
./vixi-ctl.sh compose exec -T postgres pg_restore -U vixi -d litellm --clean --if-exists < "$B/litellm.dump"
project=$(sed -n 's/^COMPOSE_PROJECT_NAME=//p' .env); envid=$(sed -n 's/^VIXI_ENV_ID=//p' .env)
docker volume create --label com.docker.compose.project="$project" --label com.docker.compose.volume=blobs "${project}_blobs"
gunzip -c "$B/blobs.tar.gz" | docker run --rm -i -v "${project}_blobs:/v" busybox:1.37.0 tar -C /v -xf -
for f in "$B"/instances/*.tar.gz; do
  [ -e "$f" ] || continue
  v=$(basename "$f" .tar.gz)
  docker volume create --label hermes.managed=control --label hermes.env="$envid" "$v"
  gunzip -c "$f" | docker run --rm -i -v "$v:/v" busybox:1.37.0 tar -C /v -xf -
done
./vixi-ctl.sh up
```

Try a restore on a spare machine before you rely on your backups. If the old `.env` names a domain, do that with its own
`PUBLIC_URL` and `VIXI_SITE_ADDRESS`.
