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

# The container runs as uid/gid 999 (Dockerfile.ts); the vault file and its WAL live here.
install -d -m 700 /etc/great-minds
install -d -m 700 -o 999 -g 999 /var/lib/great-minds
install -d -m 755 /var/lib/great-minds-web
[ -f /etc/great-minds/env.secrets ] || (umask 077 && : >/etc/great-minds/env.secrets)
echo "bootstrap done"
