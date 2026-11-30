# Shared host setup: the base module from soclib-io-team/exoscale-base, published to the
# artifacts bucket and fetched with the same AWS credentials as the state backend.
# The bucket is private; AWS_REGION=ch-dk-2 is required for module downloads too.
module "base" {
  source = "s3::https://sos-ch-dk-2.exo.io/soclib-ops-artifacts/base/7.tar.gz//base?checksum=sha256:308124488d2221a90cb72d30ce5c49ec7d0f696649362494ea9f1192e2d33243"

  # Settings (reboot time, swap, what the shipper sends) are in exoscale-base's
  # ansible/inventory/host_vars/great-minds.yml.
  name            = "great-minds"
  authorized_keys = [var.gate_public_key]
  files = {
    "/opt/great-minds/ops/bootstrap.sh" = file("${path.module}/../ops/bootstrap.sh")
  }
  runcmd = ["sh /opt/great-minds/ops/bootstrap.sh"]
}
