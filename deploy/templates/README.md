# PaaS templates

No template has a default key or password. Create your secrets on a computer with Docker first, including the Ed25519
pair that signs access tokens (control gets the private half, the edge gets the public half). Do it once and keep the
file safe: a new pair signs everyone out, and a new `VAULT_MASTER_KEY` makes saved connections unreadable.

```sh
./install.sh --env-only --non-interactive --dir ./vixi-env --public-url https://vixi.example.com
```

This writes `./vixi-env/.env` with mode 600 and checks that the pair matches. Import it into the platform as secrets, then
delete the copy or keep it encrypted. For the pair alone, run `./install.sh --env-only` in a new folder and copy only
`JWT_PRIVATE_KEY` and `JWT_PUBLIC_KEYS`.

- [Coolify](coolify/README.md) and [Dokploy](dokploy/README.md) run the same `docker-compose.yml`, unchanged.
- [Railway](railway/README.md) cannot run Vixi's sandboxes.
