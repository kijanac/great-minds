# Great Minds infrastructure (Exoscale)

OpenTofu for what Great Minds has in Exoscale (zone `ch-dk-2`):

- The VM `great-minds` (`standard.medium`: 2 cores, 4 GB; 50 GB disk), with delete protection
- The `great-minds` security group: 80 and 443 from anywhere; SSH closed unless opened (see "SSH")
- Three private buckets: `soclib-great-minds-content` (sources, articles, conversation histories),
  `soclib-great-minds-backups` (Litestream's replicas of the account file and every vault file) and
  `soclib-great-minds-releases` (release images; kept 60 days)
- The roles its keys use: `great-minds-server` (the VM: content and backups read/write, releases
  and the shared artifacts read-only), `great-minds-release` (CI: publish releases) and
  `great-minds-host-role-publish` (CI: publish the server role)

Not managed here:

- **API keys.** Created by an administrator on the roles above, never by code.
- **DNS.** `greatmind.dev` and `www.greatmind.dev` at Porkbun, A/AAAA to the `ipv4`/`ipv6` outputs.
- **The host.** Shared setup comes from the pinned base module (`base.tf`, from
  `soclib-io-team/exoscale-base`). Great Minds' own host setup is the server role `../ops/host`
  (Caddy, Litestream, the app's unit, the deploy and restore-check timers), which the server
  applies itself; first boot (`../ops/bootstrap.sh`) installs the packages and makes directories.

## Running it

State is encrypted and kept in the team's versioned bucket `soclib-tofu-state-prod` under
`great-minds/`. Module downloads need GET-object access to `soclib-ops-artifacts`.

```sh
export EXOSCALE_API_KEY=...             # an administrator's key, to create the resources
export EXOSCALE_API_SECRET=...
export AWS_ACCESS_KEY_ID="$EXOSCALE_API_KEY"   # the same key, for SOS (state, buckets, module)
export AWS_SECRET_ACCESS_KEY="$EXOSCALE_API_SECRET"
export AWS_REGION=ch-dk-2
export TF_VAR_state_passphrase=...      # this stack's own passphrase, from the password manager
tofu -chdir=infra init -backend-config="bucket=soclib-tofu-state-prod"
tofu -chdir=infra plan
```

### Internal network

The `internal` attachment reserves `10.30.0.22` in the shared network registry. The
`openbao-client` group provides a private HTTPS path to OpenBao, not access to any
secret. For adoption allow only an in-place VM update adding those two items. Keep
both public IP families, existing groups and ports, SSH settings, labels, disk,
protection, buckets, IAM and first-boot data unchanged. Reject any other change.

After attachment match the new MAC in the guest before enabling DHCP in the shared
base. Accept its /32 lease and subnet routes without replacing the public defaults
or DNS. Verify `ip route get 10.30.0.10` selects source `10.30.0.22`, private TLS to
`kv.ops.soclib.io`, public IPv4 and IPv6, application health, replication and fresh
scheduled pulls. Keep the approved local files available during OpenBao outages.

### Operator access

Never commit any of those values. The first apply creates everything, so it needs an
administrator's key; the stack's CI key (`ci-policy.json`, role `great-minds-infra-ci`) can only
read and plan.

## How changes happen

The workflow **Infrastructure** (`.github/workflows/infra.yml`) is the same as Livewire's: a PR
check validates with a module-read key only; on `main`, **plan** then **apply** with that run's
ID and plan SHA-256; a weekly read-only plan fails if Exoscale differs from the code.
Repository secrets: `MODULE_READ_KEY`, `MODULE_READ_SECRET`, `INFRA_API_KEY`, `INFRA_API_SECRET`,
`INFRA_STATE_BUCKET`, `INFRA_STATE_PASSPHRASE`, plus `EXOSCALE_RELEASE_KEY`/`_SECRET` (CI
release job) and `HOST_ROLE_KEY`/`_SECRET` (host role workflow).

## Bringing up the server

1. Add `great-minds` to `soclib-io-team/exoscale-base`'s `ansible/inventory/hosts.yml` with
   `host_vars/great-minds.yml` (below) and merge, before creating the VM.
2. `tofu apply` (administrator). Point the DNS records at the outputs.
3. Create a key on `great-minds-server`. On the VM, put it in `/etc/great-minds/env.secrets`
   (0600) as `S3_ACCESS_KEY_ID=` / `S3_SECRET_ACCESS_KEY=`, with `JWT_SECRET=`,
   `OPENROUTER_API_KEY=`, `RESEND_API_KEY=`, `RESEND_FROM_EMAIL=` and `PARALLEL_API_KEY=` if used.
   To sign in with an OIDC provider instead of email codes, add `SIGN_IN_METHODS=oidc`,
   `OIDC_ISSUER=`, `OIDC_CLIENT_ID=`, `OIDC_CLIENT_SECRET=` and `OIDC_NAME=` there too.
   To have the provider cut people off after sign-in, also set `OIDC_RECHECK_URL=` (an
   endpoint that answers 401/403 for people who have lost access) and, if that endpoint
   needs them, `OIDC_SCOPES=`.
   Then run `sudo sh /opt/great-minds/ops/bootstrap.sh` again: it writes the server's read key
   (`/etc/ship/artifacts.conf`), which starts the log shipper and the first `base-pull`. That
   fetches the server role (published on merges to `main`), which derives Litestream's and the
   deploy timer's credentials (`great-minds-keys`); the deploy timer starts the first release.
   The shipper's first install prints a line to add to `ops/ingest-users` in kijanac/monitoring.
4. Moving the live vault in is a separate, attended step (the cutover runbook). After the DNS
   records point here, `sudo touch /etc/great-minds/serve-domain`: the next pull installs Caddy's
   config, which would otherwise fail every certificate check while the domain points elsewhere.

`host_vars/great-minds.yml` for exoscale-base:

```yaml
base_reboot_time: "04:37"
base_swap_gb: 2
ship_units: 'great-minds-(deploy|restore-check)\.service|litestream\.service'
# Published by kijanac/great-minds (ops/host).
app_role: great-minds
```

## SSH

Closed: `ssh_sources` is empty, so no address can reach port 22. Deploys and the server's setup are
pulled, so nothing needs to connect in. Administrators get a shell on `great-minds` through the Exoscale
console. `ssh_sources` can open port 22 to given addresses if SSH is ever needed; the weekly drift
check fails for as long as it is set.

## Backups

Litestream replicates every committed transaction of the account file
`/var/lib/great-minds/db/account.sqlite` to `soclib-great-minds-backups/account/`, and of every vault
file under `/var/lib/great-minds/db/vaults/` to `soclib-great-minds-backups/vaults/<vault_id>.sqlite/`,
within about a second (litestream.io/tips: asynchronous; a stop flushes outstanding changes). The
vaults directory is watched (litestream.io/guides/directory-watcher): a new vault starts
replicating within seconds; a deleted vault stops, and its replica stays in the bucket. Snapshots
every 12 hours, kept 72 hours. Every morning `great-minds-restore-check` restores the newest state of
the account file and of every vault file this server holds into scratch files and runs
`integrity_check` and `foreign_key_check` on each; it reports through `job-report`, so a failed or
missing check raises the ops box's alert. Restore by hand:

```sh
systemctl stop great-minds litestream
set -a; . /etc/great-minds/litestream.env; set +a
litestream restore -config /etc/litestream.yml -o /var/lib/great-minds/restored-account.sqlite /var/lib/great-minds/db/account.sqlite
litestream restore -o /var/lib/great-minds/restored-vault.sqlite \
  "s3://soclib-great-minds-backups/vaults/<vault_id>.sqlite?endpoint=https://sos-ch-dk-2.exo.io&region=ch-dk-2&forcePathStyle=true"
# check them, then move each into place with -wal/-shm removed, chown great-minds:great-minds, start both again
```

Only one server may replicate to `account/` or `vaults/` (litestream.io/tips: concurrent replicators corrupt it).
