// Optional Alibaba Cloud network skeleton. Use a dedicated account and reviewed
// backend/provider configuration. This template does not deploy workloads or apply itself.
terraform {
  required_version = ">= 1.3.0"
  required_providers {
    alicloud = { source = "aliyun/alicloud", version = ">= 1.220.0" }
  }
}

variable "environments" {
  description = "Independent VPC and vSwitch CIDRs and zone for each selected environment. Supply non-overlapping CIDRs."
  type = map(object({
    vpc_cidr = string
    subnet_cidr = string
    zone_id = string
    extra_subnets = optional(map(object({ subnet_cidr = string, zone_id = string })), {})
  }))
  validation {
    condition = alltrue([for k in keys(var.environments) : contains(["dev", "stg", "prod"], k)])
    error_message = "Only dev, stg and prod environment keys are allowed."
  }
}

locals {
  extra_subnets = { for subnet in flatten([
    for environment, config in var.environments : [
      for name, subnet in config.extra_subnets : {
        key = jsonencode([environment, name])
        environment = environment
        name = name
        subnet_cidr = subnet.subnet_cidr
        zone_id = subnet.zone_id
      }
    ]
  ]) : subnet.key => subnet }
}

resource "alicloud_vswitch" "extra" {
  for_each = local.extra_subnets
  vswitch_name = "delivery-${each.value.environment}-${each.value.name}"
  vpc_id = alicloud_vpc.environment[each.value.environment].id
  cidr_block = each.value.subnet_cidr
  zone_id = each.value.zone_id
}

resource "alicloud_vpc" "environment" {
  for_each = var.environments
  vpc_name = "delivery-${each.key}"
  cidr_block = each.value.vpc_cidr
}

resource "alicloud_vswitch" "environment" {
  for_each = var.environments
  vswitch_name = "delivery-${each.key}"
  vpc_id = alicloud_vpc.environment[each.key].id
  cidr_block = each.value.subnet_cidr
  zone_id = each.value.zone_id
}

output "environment_networks" {
  value = { for k, v in alicloud_vpc.environment : k => { vpc_id = v.id, vswitch_id = alicloud_vswitch.environment[k].id } }
}

output "extra_vswitches" {
  value = { for key, subnet in alicloud_vswitch.extra : key => subnet.id }
}
