# Optional Alibaba Cloud network skeleton

This is a parameterized Terraform VPC/vSwitch starting point, not a complete
application network. Supply your own provider region, credentials, remote state,
non-overlapping CIDRs, availability zones, security groups, routing and private
service access. Review and validate isolation and cost before any cloud change.
Use existing resources through your own reviewed Terraform imports or adapter;
this example does not discover, import or modify existing resources automatically.

For a local preview of this template use `terraform init -backend=false` and
`terraform plan` with an operator-supplied variables file; these commands need
provider installation and may contact Alibaba Cloud. They are separate from Kit's
fully offline `delivery topology plan`. No apply, cutover, or deletion is invoked
by Kit. Cloud provisioning, credentials, route rules and readback need independent
operator authorization and verification.

`security.tf` adds one group per environment, explicit parameterized ingress and
egress rules, and optional bindings to existing ECS instances. Rule and binding
maps default to empty. Set each environment, CIDR and port deliberately and verify
that every referenced host belongs to that VPC. Group attachment changes a real
host when applied. Other security groups, provider defaults and routes may still
permit access: inspect the effective rules and routes, and add deny controls as
appropriate. Roles in `host_bindings` are inventory labels, not OS configuration
or identity grants. `../host/cloud-init.yaml.tftpl` is an optional Terraform
`templatefile` input that writes a non-secret role marker; use a separately
reviewed provisioning workflow to apply it. Compare provider readback against the
model independently; Kit's `topology policy` creates a closed-intent inventory,
not provider rules or proof of enforcement.

The estate plan emits `network.terraformVariables` in the variables-file shape.
For example, from the project root (adjust the kit path and config):

```sh
node .vibe-coding/kit/cli.mjs delivery estate plan --config .vibe-coding/delivery/estate.json > estate-plan.json
node -e 'const fs=require("node:fs"); const p=JSON.parse(fs.readFileSync("estate-plan.json")); fs.writeFileSync("network.auto.tfvars.json", JSON.stringify(p.network.terraformVariables,null,2)+"\n")'
```

Replace every `<aliyun-zone-id:...>` placeholder with an actual zone ID for the
chosen region and verify CIDR isolation before using the file. `extra_subnets`
creates additional vSwitches; the first vSwitch retains its existing Terraform
resource address. Additional outputs are keyed by JSON-encoded environment/name
pairs. The template covers only VPC and vSwitch resources; dependency and egress
flows in the plan are candidates requiring explicit provider, port, routing and
security review, not applied rules.
