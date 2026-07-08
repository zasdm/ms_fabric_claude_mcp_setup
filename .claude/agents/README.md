# Fabric Agent Roster

Call any of these by name (e.g. "use **fabric-explorer** to …" or just describe
the task and Claude will route to the right one). Each has one obvious job.

## New roster (end-to-end across all workspaces)

| Agent | Call it when you want to… | Backed by |
|-------|---------------------------|-----------|
| **fabric-explorer** | Find where something lives / inventory / lineage across all 12 workspaces (read-only) | fabric-tools + fabric-local MCP |
| **fabric-engineer** | Build/edit notebooks, pipelines, dataflows, medallion ETL, lakehouse loads | fabric-tools + fabric-local + skills-for-fabric |
| **semantic-modeler** | Add/fix measures, columns, relationships, DAX, RLS, TMDL | powerbi-modeling MCP + data-goblin skills |
| **model-auditor** | Review/health-check a semantic model before shipping (read-only) | powerbi-modeling MCP + data-goblin BPA/lineage |
| **report-builder** | Build/review reports, Deneb visuals, paginated, themes | fabric-tools + report skills |
| **sql-analyst** | Query/profile data via lakehouse/warehouse SQL | fabric-tools `fabric_sql_query` |
| **capacity-analyst** | Diagnose CU consumption / throttling / read the Metrics app | Metrics model + inventory |
| **deployment-manager** | Promote items Dev → Test → Prod (with diffs + sign-off) | fabric-tools item-definition |
| **access-governor** | Review/manage OneLake access roles, shortcuts, data sharing | fabric-local onelake_* |

## Existing agents (kept — DnA Great Expectations data quality)

| Agent | Job |
|-------|-----|
| **data-quality-orchestrator** | Entry point for all GX data-quality work; routes to the specialists below |
| **business-knowledge-expert** | What the data *means* (clinical-trial / BD / traits / enrollment domains) |
| **gx-configure** | Author expectation suites (`gx_config_*` notebooks) |
| **gx-intg** | Wire DQ into pipelines / the DAG (`gx_intg_*`) |
| **resource-manager** | Compute/CU cost review of a specific command before it runs |

## How they fit together

- **Discovery → work:** start with `fabric-explorer`, then it hands off.
- **Engineering flow:** `fabric-engineer` builds → `data-quality-orchestrator`
  adds GX checks → `sql-analyst` validates → `resource-manager` reviews cost →
  `deployment-manager` promotes.
- **Modeling flow:** `semantic-modeler` builds → `model-auditor` reviews →
  `deployment-manager` promotes → `report-builder` builds reports on top.
- **Platform:** `capacity-analyst` watches CU; `access-governor` guards sharing.

## Backing capability (community packages)

Knowledge/skills live under `community/` (cloned):
- `community/skills-for-fabric/` — Microsoft's Fabric skills + agents
- `community/power-bi-agentic-development/` — data-goblin Power BI skills + agents + hooks

To register them as first-class Claude Code plugins (optional, do this in an
interactive `claude` session — the CLI isn't on PATH in this environment):

```
claude plugin marketplace add microsoft/skills-for-fabric
claude plugin marketplace add data-goblin/power-bi-agentic-development
```

The roster agents already reference these skills by path, so they work even
without registering the marketplaces.

## Safety model (baked into every writing agent)

- **Dev-first:** authoring defaults to `DnA - Dev - *`. Prod / `DMClinic` /
  `DMFabricWorkspace (Staging)` / `Trially_Data_Sharing` require explicit,
  per-action confirmation naming the workspace.
- **Read-before-write:** definition edits always fetch all parts, edit, write all
  parts back (updateDefinition replaces the whole thing).
- **Capacity-aware:** on "capacity exceeded", stop and report — never retry-loop.
- **Auth:** ambient `az login` (fabric MCPs) + one-time MSAL browser sign-in
  (powerbi-modeling). No secrets stored.
