# Shared host setup: the base module from soclib-io-team/exoscale-base, published to the
# artifacts bucket and fetched with the same AWS credentials as the state backend.
# The bucket is private; AWS_REGION=ch-dk-2 is required for module downloads too.
module "base" {
  source = "s3::https://sos-ch-dk-2.exo.io/soclib-ops-artifacts/base/6.tar.gz//base?checksum=sha256:6331e887d918fe704241f731e24d7ed85566310da6f1e5fc5a214bba1d690164"

  # Settings (reboot time, swap, what the shipper sends) are in exoscale-base's
  # ansible/inventory/host_vars/great-minds.yml.
  name = "great-minds"
  files = {
    "/opt/great-minds/ops/bootstrap.sh" = file("${path.module}/../ops/bootstrap.sh")
  }
  runcmd = ["sh /opt/great-minds/ops/bootstrap.sh"]
}
