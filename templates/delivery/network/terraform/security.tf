// Empty rule and attachment maps are the safe default. Review provider defaults,
// existing instance groups and effective routes: this file alone cannot establish
// a deny-by-default policy. The operator supplies and reviews each rule.
variable "network_rules" {
  description = "Reviewed security group ingress/egress rules keyed by identifier."
  type = map(object({
    environment = string
    direction   = string
    protocol    = string
    port_range  = string
    cidr        = string
    priority    = number
  }))
  default = {}
  validation {
    condition = alltrue([for r in values(var.network_rules) : contains(["ingress", "egress"], r.direction) && contains(["tcp", "udp"], r.protocol) && can(cidrhost(r.cidr, 0)) && can(regex("^[0-9]+/[0-9]+$", r.port_range)) && r.priority >= 1 && r.priority <= 100])
    error_message = "Rules require ingress/egress, tcp/udp, numeric Alibaba port range, valid CIDR and priority 1..100."
  }
}

variable "host_bindings" {
  description = "Existing ECS instance IDs and their environment and role; caller verifies instance ownership and VPC."
  type = map(object({ environment = string, instance_id = string, role = string }))
  default = {}
  validation {
    condition = alltrue([for h in values(var.host_bindings) : contains(["runner", "builder", "controller", "proxy", "gateway", "service", "worker", "release"], h.role)])
    error_message = "Each host binding must use a supported role."
  }
}

resource "alicloud_security_group" "environment" {
  for_each = var.environments
  security_group_name = "delivery-${each.key}"
  vpc_id = alicloud_vpc.environment[each.key].id
}

resource "alicloud_security_group_rule" "declared" {
  for_each = var.network_rules
  security_group_id = alicloud_security_group.environment[each.value.environment].id
  type = each.value.direction
  ip_protocol = each.value.protocol
  port_range = each.value.port_range
  cidr_ip = each.value.cidr
  priority = each.value.priority
  policy = "accept"
}

resource "alicloud_security_group_attachment" "host" {
  for_each = var.host_bindings
  security_group_id = alicloud_security_group.environment[each.value.environment].id
  instance_id = each.value.instance_id
}

output "host_role_bindings" {
  description = "Declared roles for comparison with independent provider readback."
  value = { for name, host in var.host_bindings : name => { environment = host.environment, instance_id = host.instance_id, role = host.role, security_group_id = alicloud_security_group.environment[host.environment].id } }
}
