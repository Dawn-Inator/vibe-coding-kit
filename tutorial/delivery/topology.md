# Network topology

The topology component is an offline declaration checker. The delivery installer
provides declarations under `.vibe-coding/delivery/network/` when selected. Raw `delivery init` templates are starting examples; `delivery setup` instead tailors `topology.json`, `aliyun.json` and `fleet.json` to the selected environments, machines and ops modules. These three generated views describe the same selected inventory. The raw `topology.json` template is a synthetic local example; the raw `aliyun.json`
template is a synthetic dev/stg/prod example with separate environment nodes. Neither is a
claim about deployed infrastructure. Edit the files and substitute real identity
references, owners and probe descriptions before using them as a design record.
Do not put credentials in the declaration.

From a Kit checkout, using a project root that has the component installed:

```sh
node cli.mjs delivery topology check --project-root /path/to/project
node cli.mjs delivery topology plan --project-root /path/to/project
node cli.mjs delivery topology render --project-root /path/to/project --config .vibe-coding/delivery/network/aliyun.json
node cli.mjs delivery topology diff --project-root /path/to/project --observed inventory/network.json
```

`check` validates declarations; `plan` and `render` return a textual directed
connection diagram and an access matrix as JSON. `plan` explicitly identifies
itself as an offline preview. `diff` compares nodes and edges by ID and reports
missing, unexpected and changed declarations; a difference produces `ok: false`.
The observed file must use the same schema and comes from an operator's separate
inventory/readback process. Kit does not query resources, test reachability,
resolve DNS, verify TLS, enforce firewall rules, or determine whether a probe
succeeded. A matching file is not evidence of an actual deployment.

Every edge states initiator (`from`), destination (`to`), protocol, port, outbound
direction, environment, whether its path is public, identity reference, probe and
owner. Every node records its environment, role, trust domain, exposure and owner.
The checker rejects invalid references, duplicate IDs/connections, direct links
between isolated environments, public database/cache/queue access and ordinary
execution-host access to non-local data services. `shared` and `external` nodes
are intentional boundaries; the checker cannot prove that shared services isolate
tenants, identities, data or routes. Independently review these paths and network
policy. The schema documents the shape; the runtime also checks relationships.
Input paths must be project-relative and must not traverse symlinks.

`network/terraform/` provides an optional Alibaba Cloud skeleton with a VPC,
vSwitch and security group per selected environment. Its parameterized rule and
existing-instance attachment maps default to empty; declared rules are accept
rules. Host bindings attach the environment group to existing ECS instances.
Their role field is an inventory label, not a role-specific group, workload
configuration or identity grant. The skeleton has no workloads or traffic
switching; see its README for limitations. Applying or destroying infrastructure
is an operator action outside this CLI. Run an actual provider plan, review cost,
permissions and isolation, separately authorize changes, and verify deployed
state with provider readback. No cloud SDK, credentials or external network is
needed for the topology commands.

`node cli.mjs delivery topology policy --project-root /path/to/project` emits a
closed-intent inventory (declared allowed edges and a default-deny intent). It
does not configure or verify the provider firewall. Review the parameterized
security-group rule and existing-host binding examples in `network/terraform/`;
their maps are empty by default. Provider defaults, other groups, routes and
shared infrastructure must be checked separately before claiming isolation.

## Multi-machine fleet example

`fleet.json` is an optional synthetic inventory, copied with the network template.
It separates light, heavy and load runners, Android and macOS builders, a control
hub and control database, a signing boundary, private artifact storage, local
test fixtures, observability, and per-environment static and media origins. It
also models an optional GitHub retrieval relay, a separate repository mirror and
read-only tool mirror, and an egress proxy. Remove the relay and its edges if it
is not used; provision the equivalent separately reviewed retrieval path. Identity
values are descriptive references only, never credentials or provisioned roles.
Inspect the declared paths from the Kit checkout with:

```sh
node cli.mjs delivery topology plan --project-root /path/to/project --config .vibe-coding/delivery/network/fleet.json
```

Execution hosts are prohibited from directly reaching prod nodes, control or
signing identities/controllers, and management data stores. A local fixture
represents isolated per-run test infrastructure; the operator must actually
provision unique ephemeral fixtures and enforce isolation. The model cannot
prove proxy authorization, repository read-only permissions, key custody, CDN
origin restrictions, or end-to-end isolation through shared services. Operators
must restrict egress to explicit destinations, bind identities to least privilege,
keep signing material inside its boundary, and check effective network policy and
provider readback. A model's omitted edge does not create a firewall rule. The
Terraform skeleton is not a complete deployable fleet; provisioning the hosts,
relay, mirrors, signing, fixture lifecycle and per-environment delivery remains a
separate implementation and authorization.

使用 `delivery setup` 时，三个视图按项目选择定制，并非直接复制原始模板；任何视图都不是实际部署证明。需要环境、服务与韧性联合规划及一致性检查时，参见 [Estate 指南](estate/README.md)。
