output "ipv4" {
  description = "Public address: greatmind.dev and www.greatmind.dev (Porkbun DNS) and the gate's target point here."
  value       = exoscale_compute_instance.great_minds.public_ip_address
}

output "ipv6" {
  description = "Public IPv6 address, for the AAAA records."
  value       = exoscale_compute_instance.great_minds.ipv6_address
}
