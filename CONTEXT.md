# Belfry

Belfry is a local observability workbench for inspecting telemetry emitted by
software under development.

## Language

**Service**:
An instrumented application component identified by its namespace, name, and
deployment environment. A trace may involve multiple Services.
_Avoid_: Application, project, root service

**Service Filter**:
A selection of zero or more Services used to narrow telemetry. A trace matches
when any participating span belongs to a selected Service, while its detail
always retains the complete cross-Service trace.
_Avoid_: Root-service filter, service switcher

**Telemetry Workspace**:
The interactive context in which a developer filters telemetry, selects traces,
spans, and logs, and follows correlations between them. Belfry presents the same
Workspace behavior through its browser interface.
_Avoid_: Dashboard, screen, page

**Workspace Session**:
One running Telemetry Workspace: the developer's current filters and selections
together with the telemetry loaded for them. Each open browser tab has its own.
_Avoid_: Controller, workspace store, connection

**Daemon**:
The single machine-wide Belfry process that receives telemetry and serves every
Telemetry Workspace. It continues running independently of any open interface.
_Avoid_: Project server, web process

**Telemetry Store**:
The machine-wide retained history of telemetry received by the Daemon. Projects
share one Store and distinguish their telemetry through Service Filters.
_Avoid_: Project database, workspace database

**Query API**:
The bounded, typed interface through which web, script, and agent
clients inspect the Telemetry Store. All clients observe the same query and
correlation semantics.
_Avoid_: UI API, agent API, raw SQL API

**Setup Skill**:
Instructions, versioned with Belfry, that teach a coding agent to connect a
project's own instrumentation to Belfry and prove its telemetry arrives. How the
project is instrumented remains the project's decision.
_Avoid_: Instrumentation guide, framework integration

**Debugging Skill**:
Instructions, versioned with Belfry, that teach a coding agent to investigate a
connected project's behavior using correlated evidence from the Telemetry Store.
_Avoid_: MCP server, AI telemetry integration
