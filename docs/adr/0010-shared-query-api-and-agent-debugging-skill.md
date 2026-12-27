# Shared Query API and Agent Debugging Skill

Status: Amended by [0011 Web Workspace as the Shipped Interactive Interface](./0011-web-workspace-as-shipped-interface.md)
and [0012 CLI as the Agent Interface](./0012-cli-as-the-agent-interface.md)

Belfry exposes one bounded, typed Query API for its terminal interface, web
interface, scripts, and coding agents, with generated OpenAPI documentation.
The repository includes a `skills/belfry-debug` Debugging Skill that teaches
Daemon discovery, OTLP trace and log export, ingestion verification, Service
inspection, bounded search, exact correlation, and evidence-driven debugging.
The skill uses Belfry CLI commands for lifecycle and discovery and JSON HTTP
requests for queries. It is repository tooling rather than runtime-served
content. Belfry does not include an MCP server or a separate agent-only API, and
agent support does not introduce AI-specific telemetry semantics.
