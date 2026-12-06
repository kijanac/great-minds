variable "state_passphrase" {
  description = "State and plan encryption passphrase, this stack's own. Supply through TF_VAR_state_passphrase; never commit it."
  type        = string
  sensitive   = true

  validation {
    condition     = length(var.state_passphrase) >= 32
    error_message = "Use this stack's random state passphrase (at least 32 characters)."
  }
}

variable "ssh_sources" {
  description = "Addresses allowed to reach SSH. None by default: deploys and setup are pulled, and administrators use the Exoscale console."
  type        = map(string)
  default     = {}
}

variable "ssh_key" {
  description = "Exoscale SSH key name installed at creation only (ignored afterwards)."
  type        = string
  default     = "devbox-agent"
}
