# Great Minds' server and what it needs in Exoscale: the VM, its firewall, three buckets and the
# roles their keys use. Not managed here: API keys (created by an administrator, never by code),
# DNS (greatmind.dev at Porkbun -> the address outputs), and everything on the host
# (../ops: Caddy, Litestream, the units and timers, /etc/great-minds).

locals {
  zone = "ch-dk-2"
  # Ubuntu 24.04 LTS, the template the other servers were created from; ignored after creation.
  ubuntu_template_id = "21180320-08b4-439e-aa2e-c817ab76ae1f"
  content_bucket     = "soclib-great-minds-content"
  backups_bucket     = "soclib-great-minds-backups"
  releases_bucket    = "soclib-great-minds-releases"
}

# --- Firewall ------------------------------------------------------------------
# Rules use the API's lowercase type/protocol: other casing forces replacement.

resource "exoscale_security_group" "great_minds" {
  name        = "great-minds"
  description = "Great Minds: SSH from the gate, web from anywhere"

  lifecycle {
    prevent_destroy = true
  }
}

resource "exoscale_security_group_rule" "ssh" {
  for_each = var.ssh_sources

  security_group_id = exoscale_security_group.great_minds.id
  description       = "SSH from ${each.key}"
  type              = "ingress"
  protocol          = "tcp"
  cidr              = each.value
  start_port        = 22
  end_port          = 22
}

resource "exoscale_security_group_rule" "web" {
  for_each = {
    http-v4  = { port = 80, cidr = "0.0.0.0/0" }
    https-v4 = { port = 443, cidr = "0.0.0.0/0" }
    http-v6  = { port = 80, cidr = "::/0" }
    https-v6 = { port = 443, cidr = "::/0" }
  }

  security_group_id = exoscale_security_group.great_minds.id
  description       = "Web: ${each.key}"
  type              = "ingress"
  protocol          = "tcp"
  cidr              = each.value.cidr
  start_port        = each.value.port
  end_port          = each.value.port
}

# --- Server --------------------------------------------------------------------

resource "exoscale_compute_instance" "great_minds" {
  zone        = local.zone
  name        = "great-minds"
  type        = "standard.medium" # 2 cores, 4 GB: the API, Update and the vault's reader connections
  disk_size   = 50
  template_id = local.ubuntu_template_id
  ssh_keys    = [var.ssh_key]
  ipv6        = true
  labels      = { app = "great-minds" }

  security_group_ids = [exoscale_security_group.great_minds.id]

  # First boot only: shared host setup, then Great Minds' bootstrap.
  user_data = module.base.user_data

  # Provider 0.77.0 cannot read this and re-applies it on every VM update
  # (absent = protection removed), so it must stay set.
  destroy_protected = true

  lifecycle {
    prevent_destroy = true
    ignore_changes = [
      template_id, ssh_keys, ssh_key, user_data,
      anti_affinity_group_ids, deploy_target_id, enable_secure_boot,
    ]
  }
}

# --- Buckets -------------------------------------------------------------------

resource "aws_s3_bucket" "content" {
  bucket        = local.content_bucket
  force_destroy = false
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket" "backups" {
  bucket        = local.backups_bucket
  force_destroy = false
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket" "releases" {
  bucket        = local.releases_bucket
  force_destroy = false
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_acl" "private" {
  for_each = {
    content  = aws_s3_bucket.content.id
    backups  = aws_s3_bucket.backups.id
    releases = aws_s3_bucket.releases.id
  }
  bucket = each.value
  acl    = "private"
}

# Litestream manages its own snapshot and LTX retention in the backups bucket
# (litestream.yml); a lifecycle rule there would fight it (Exoscale's own warning).
# The content bucket's staging rule is set by the app itself (ensureS3Bucket).

resource "aws_s3_bucket_lifecycle_configuration" "releases" {
  bucket = aws_s3_bucket.releases.id

  rule {
    id     = "old-releases"
    status = "Enabled"
    filter {
      prefix = ""
    }
    expiration {
      days = 60
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

# --- Roles for the keys --------------------------------------------------------
# Keep each expression's spelling/spacing as stored by Exoscale.

resource "exoscale_iam_role" "server" {
  name        = "great-minds-server"
  description = "Great Minds VM: content and backups read/write, releases and shared artifacts read-only"
  editable    = true

  policy = {
    default_service_strategy = "deny"
    services = {
      sos = {
        type = "rules"
        rules = [
          {
            action     = "allow"
            expression = "parameters.bucket in ['${local.content_bucket}', '${local.backups_bucket}']"
          },
          {
            action     = "allow"
            expression = "parameters.bucket == '${local.releases_bucket}' && operation == 'get-object'"
          },
          {
            action     = "allow"
            expression = "parameters.bucket == 'soclib-ops-artifacts' && operation == 'get-object'"
          },
        ]
      }
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "exoscale_iam_role" "release" {
  name        = "great-minds-release"
  description = "Great Minds CI: publish release images to its bucket only"
  editable    = true

  policy = {
    default_service_strategy = "deny"
    services = {
      sos = {
        type = "rules"
        rules = [
          {
            action     = "allow"
            expression = "parameters.bucket == '${local.releases_bucket}' && operation in ['put-object', 'abort-multipart-upload', 'head-object']"
          },
        ]
      }
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "exoscale_iam_role" "host_role_publish" {
  name        = "great-minds-host-role-publish"
  description = "Great Minds CI: publish the VM's server role under roles/great-minds/"
  editable    = true

  policy = {
    default_service_strategy = "deny"
    services = {
      sos = {
        type = "rules"
        rules = [{
          action     = "allow"
          expression = "parameters.bucket == 'soclib-ops-artifacts' && operation == 'put-object' && parameters.key.startsWith('roles/great-minds/')"
        }]
      }
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}
