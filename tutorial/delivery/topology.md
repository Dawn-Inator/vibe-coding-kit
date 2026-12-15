# Network topology

The topology component is an offline declaration checker. The delivery installer
copies `templates/delivery/network/` to `.vibe-coding/delivery/network/` when
selected. The default `topology.json` is a synthetic local example; `aliyun.json`
is a synthetic dev/stg/prod example with separate environment nodes. Neither is a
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

`network/terraform/` provides an optional Alibaba Cloud VPC and vSwitch skeleton
parameterized by environment. It has no security groups, workloads or traffic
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
