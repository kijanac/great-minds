terraform {
  required_version = ">= 1.13.2, < 2.0.0"

  required_providers {
    exoscale = {
      source  = "exoscale/exoscale"
      version = "0.77.0"
    }
    # Exoscale's provider has no bucket resources; SOS's S3 API manages the buckets only.
    aws = {
      source  = "hashicorp/aws"
      version = "5.99.1"
    }
  }

  # State lives in the team's versioned SOS bucket, under this stack's own prefix.
  # Bucket: -backend-config="bucket=..."; credentials: AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY.
  backend "s3" {
    region = "ch-dk-2"
    key    = "great-minds/terraform.tfstate"
    endpoints = {
      s3 = "https://sos-ch-dk-2.exo.io"
    }
    use_path_style              = true
    use_lockfile                = true
    skip_credentials_validation = true
    skip_region_validation      = true
    skip_metadata_api_check     = true
    skip_requesting_account_id  = true
    skip_s3_checksum            = true
  }

  encryption {
    key_provider "pbkdf2" "state" {
      passphrase = var.state_passphrase
    }
    method "aes_gcm" "state" {
      keys = key_provider.pbkdf2.state
    }
    state {
      method   = method.aes_gcm.state
      enforced = true
    }
    plan {
      method   = method.aes_gcm.state
      enforced = true
    }
  }
}

# Reads EXOSCALE_API_KEY / EXOSCALE_API_SECRET.
provider "exoscale" {}

# Reads AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY: the same Exoscale key, for SOS.
provider "aws" {
  region                      = "ch-dk-2"
  s3_use_path_style           = true
  skip_credentials_validation = true
  skip_region_validation      = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
  endpoints {
    s3 = "https://sos-ch-dk-2.exo.io"
  }
}
