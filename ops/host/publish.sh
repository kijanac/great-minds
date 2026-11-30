#!/bin/sh
# Publishes this commit's server role for the Great Minds VM to pull, and names it current:
#   ARTIFACTS_KEY=... ARTIFACTS_SECRET=... sh ops/host/publish.sh
# Run by .github/workflows/host-role.yml on merges to main (a key on great-minds-host-role-publish).
set -eu
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
bucket=https://sos-ch-dk-2.exo.io/soclib-ops-artifacts/roles/great-minds
id=$(git rev-parse HEAD)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
(umask 077; printf 'user = "%s:%s"\n' "$ARTIFACTS_KEY" "$ARTIFACTS_SECRET" > "$tmp/auth")
put() { curl -fsS -m 120 -K "$tmp/auth" --aws-sigv4 aws:amz:ch-dk-2:s3 -T "$1" "$bucket/$2"; }
git archive --format=tar HEAD:ops/host tasks handlers files | gzip -n > "$tmp/role.tar.gz"
sum=$(sha256sum "$tmp/role.tar.gz" | cut -d' ' -f1)
put "$tmp/role.tar.gz" "$id.tar.gz"
echo "$id $sum" > "$tmp/current"
put "$tmp/current" current
echo "published roles/great-minds/$id (sha256 $sum)"
