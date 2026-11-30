#!/bin/sh
# After the shared base setup, cloud-init writes this folder to /opt/great-minds/ops and runs this
# as root, once. It installs the packages and makes the directories. Everything else on the host
# (Caddy's config, the units and timers, Litestream's config) is the server role in host/, which
# the server applies itself once its key is in place. Safe to run again; never touches secrets.
# Afterwards, by hand (infra/README.md): /etc/great-minds/env.secrets, then the vault file.
set -eu
export DEBIAN_FRONTEND=noninteractive

apt-get update -qq
apt-get install -y -qq caddy sqlite3 zstd python3 curl >/dev/null

# Litestream from its release, pinned by checksum (v0.5.18, checksums.txt of that release).
litestream_deb=litestream-0.5.18-linux-x86_64.deb
litestream_sha256=11d36a2d2058731ee99f201f6b68a52fcb1dd3050bdfd2237f7f39741dafe6ae
if [ "$(dpkg-query -W -f '${Version}' litestream 2>/dev/null || true)" != 0.5.18 ]; then
  tmp=$(mktemp -d)
  curl -fsSL -o "$tmp/$litestream_deb" "https://github.com/benbjohnson/litestream/releases/download/v0.5.18/$litestream_deb"
  echo "$litestream_sha256  $tmp/$litestream_deb" | sha256sum -c - >/dev/null
  dpkg -i "$tmp/$litestream_deb" >/dev/null
  rm -rf "$tmp"
fi

# The container runs as uid/gid 10001 (Dockerfile.ts). A host account with that id keeps any
# package's system user (Caddy's took 999) from ever owning the vault file and its WAL.
getent group great-minds >/dev/null || groupadd --gid 10001 great-minds
getent passwd great-minds >/dev/null ||
  useradd --uid 10001 --gid 10001 --no-create-home --home-dir /var/lib/great-minds --shell /usr/sbin/nologin great-minds
install -d -m 700 /etc/great-minds
install -d -m 700 -o great-minds -g great-minds /var/lib/great-minds
install -d -m 755 /var/lib/great-minds-web
[ -f /etc/great-minds/env.secrets ] || (umask 077 && : >/etc/great-minds/env.secrets)

# The server's read key for the artifacts bucket, from its storage key in env.secrets: the log
# shipper and the server role are fetched with it, and writing it starts both (their path units
# watch it). Run this again once the key is in env.secrets; the role keeps it in step afterwards.
key=$(sed -n 's/^S3_ACCESS_KEY_ID=//p' /etc/great-minds/env.secrets)
secret=$(sed -n 's/^S3_SECRET_ACCESS_KEY=//p' /etc/great-minds/env.secrets)
if [ -n "$key" ] && [ -n "$secret" ]; then
  install -d -m 700 /etc/ship
  (umask 077 && printf 'user = "%s:%s"\n' "$key" "$secret" >/etc/ship/.artifacts.conf.part)
  mv /etc/ship/.artifacts.conf.part /etc/ship/artifacts.conf
  systemctl start ship-install || true
fi
echo "bootstrap done"
