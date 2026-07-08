# Data Quality on Microsoft Fabric — Great Expectations Discovery & Architecture

> **Scope of this document.** Everything discovered about the Great Expectations
> (GX) data-quality setup in the **DnA – Dev – Engineering** Microsoft Fabric
> workspace (medallion architecture), plus the multi-agent workflow created to
> operate it. Written 2026-07-02.

---

## 1. How this environment is wired

| Piece | Detail |
|---|---|
| Access layer | Microsoft **Fabric MCP server** (`@microsoft/fabric-mcp`, mode `all`) configured in [.mcp.json](.mcp.json). Auth is per-user Entra ID. |
| Data plane | OneLake (`api.onelake.fabric.microsoft.com`, region South Central US / regional endpoint Qatar Central). |
| Setup scripts | [setup-fabric-mcp.ps1](setup-fabric-mcp.ps1) (installs Az CLI + Node, signs in, writes `.mcp.json`) and [team-fabric-mcp/SETUP.md](team-fabric-mcp/SETUP.md) (Claude Desktop variant). |

**Note on flakiness:** the OneLake endpoint intermittently returns
`503 – No such host is known`. It is transient — retrying the same call 1–2
times succeeds.

---

## 2. Workspaces discovered

| Workspace | Object ID | Role |
|---|---|---|
| **DnA – Dev – Engineering** | `48a4ef8e-818a-4a28-9f5a-130a64f8de6e` | **Primary working workspace (this project).** |
| DnA – Test – Engineering | `f88cb5b1-b5fc-436c-9ddc-dae6f5943c83` | Test promotion target. |
| DnA – Prod – Engineering | `6c26a47b-8637-4108-a567-4e173053977d` | Production. |
| FabricWorkspace, DMFabricWorkspace (Staging), Trially_Data_Sharing | — | Other/unrelated. |

A three-stage **Dev → Test → Prod** promotion path exists. All work in this
project happens in **Dev**.

---

## 3. Medallion architecture

The workspace implements a classic **Bronze → Silver → Gold** medallion layout
across three Lakehouses:

| Layer | Lakehouse | Purpose |
|---|---|---|
| 🥉 Bronze | `DnA` | Raw ingested data (as landed from source systems). |
| 🥈 Silver | `DNA_Silver_` | Cleaned / conformed / transformed. |
| 🥇 Gold | `DNA_Gold` | Business-ready, aggregated, SCD-managed. |

### Transformation & orchestration assets (non-GX)

- **Pipelines (17):** `Bronze`, `Silver`, `Gold`, `Master_Orchestrator`
  (top-level driver), plus domain loaders `Geography`, `bd_tables`,
  `traits_tables`, `enrollment_tables`, `enrollment_traits_tables`,
  `traits_transformation_silver_layer`, and several test pipelines.
- **CopyJobs (3):** `copyjob1..3` (source ingestion into Bronze).
- **Transformation notebooks:** `BD_Transformation_Silver`,
  `Traits_Transformation_Silver`, `bd_transformation_silver_layer`,
  `enrollment_transformation_silver_layer`, `silver_to_gold_main_flow`,
  `Traits_Silver_to_Gold`, `bd_gold_layer_scd`, `traits_gold_layer_scd`,
  `enrollment_gold_layer_scd`, `datedimesnion`, plus `common_functions`
  (shared utilities) and `Table aggregations`.

The **Gold** layer uses **SCD** (slowly-changing-dimension) notebooks
(`*_gold_layer_scd`), so history/versioning is tracked at Gold.

---

## 4. The Great Expectations data-quality subsystem

This is the heart of the project. GX is delivered as a **paired-notebook**
pattern, one pair per table, discovered under the two folders named in the
request:

| Folder (logical) | Contents | Count |
|---|---|---|
| **gx_configurations** | `gx_config_<table>` notebooks — *define* expectation suites / DQ conditions. Plus the **`gx_configurations` Spark Environment** (where the `great_expectations` library is installed & pinned). | **67** config notebooks |
| **gx_pipeline_integrations** | `gx_intg_<table>` notebooks — *run* the suites against medallion data and route results. | **72** integration notebooks |

### 4.1 Key shared / control assets

| Asset | Type | Role |
|---|---|---|
| `gx_config_template_v3` | Notebook | **Canonical template** for a config notebook. All `gx_config_*` mirror this. |
| `gx_intg_template_v4` | Notebook | **Canonical template** for an integration notebook. All `gx_intg_*` mirror this. |
| `DAG_gx_intg_10` | Notebook | **Orchestrator** that runs the set of `gx_intg_*` notebooks as a DAG. |
| `validation_failures` | Notebook | Central **failure-routing / breach-logging** contract for validation results. |
| `gx_configurations` | Spark Environment | Runtime where `great_expectations` is installed; guarantees suites run identically. |
| `common_functions` | Notebook | Shared helpers reused across DQ + transformation notebooks. |
| `POC_Agent` | Notebook | Existing agent/automation proof-of-concept. |
| `Dev` | Spark Environment | General dev Spark environment. |

### 4.2 The config ↔ integration contract

```
                gx_configurations                    gx_pipeline_integrations
        ┌──────────────────────────────┐     ┌────────────────────────────────────┐
        │  gx_config_<table>           │     │  gx_intg_<table>                   │
        │  (from gx_config_template_v3)│ ──▶ │  (from gx_intg_template_v4)        │
        │  • builds GX context         │suite│  • reads data at the right layer   │
        │  • defines expectation suite │names│    (Bronze DnA / Silver / Gold)    │
        │  • per-column & table rules  │ &   │  • runs the suite                  │
        └──────────────────────────────┘param└──────────────┬─────────────────────┘
                                                             │ results
                                                             ▼
                                              ┌──────────────────────────────┐
                                              │  validation_failures         │
                                              │  (log / quarantine / alert)  │
                                              └──────────────────────────────┘
                                                             ▲ orchestrated by
                                              ┌──────────────────────────────┐
                                              │  DAG_gx_intg_10              │
                                              │  + Bronze/Silver/Gold /      │
                                              │    Master_Orchestrator       │
                                              └──────────────────────────────┘
```

- **1:1 pairing** — `gx_config_<table>` defines the rules; `gx_intg_<table>`
  executes them. Suite names and parameters are kept aligned so integration can
  locate the config's suites.
- **Templates enforce consistency** — new tables are added by cloning
  `gx_config_template_v3` / `gx_intg_template_v4`.
- **DAG_gx_intg_10** batches the integration runs; results funnel through
  `validation_failures`; the medallion pipelines
  (`Bronze`/`Silver`/`Gold`/`Master_Orchestrator`) trigger DQ at the right stage.

### 4.3 Data domains under DQ coverage

Config-notebook prefixes reveal the business domains being validated:

| Prefix | Domain | # config notebooks |
|---|---|---|
| `bd_` | Business Development — opportunities, leads, sponsors, sponsor programs, studies, sites, principal investigators, therapeutic areas, geography (country/region/state/city/metro), LOV master/detail, priorities, statuses, checklists, interactions, audit trail. | 31 |
| `traits_` | Clinical operations — subjects, patients, procedures, visits, medical history, concomitant meds, vaccine history, study arms, BMI, WOCBP status, key IDs, CRIO procedures. | 24 |
| `db_` | Sources / CRO reference data. | 2 |
| `comtrak_` | ComTrak patient data. | 2 |
| `enrollmentwitharms`, `armclassification`, `subjectstudymetrics`, `bq_subject_visit`, `Randomization_Procedure` | Enrollment / arms / metrics / randomization. | ~5 |
| `EDCArchive*` | EDC archive validation. | 2 |

> Domain in one line: this is a **clinical-trials data platform** (patients,
> subjects, studies, sites, sponsors, investigators) with a business-development
> pipeline feeding it.

---

## 5. Inferred code architecture of a GX notebook pair

> ⚠️ **Source-code limitation (important).** The Python source of the notebooks
> could **not** be retrieved through the current Fabric MCP toolset. SynapseNotebook
> items store their source in the Fabric **artifact definition store**
> (`items/{id}/getDefinition`), not in the OneLake `Files/`/`Tables/` blob areas
> that the MCP `onelake_*` tools reach — so `download_file`/`list_files` on a
> notebook return `400 Bad Request` / empty. The structure below is inferred from
> naming conventions, the GX + Fabric medallion norms, and the asset topology. To
> confirm/enrich it, see §8.

**`gx_config_<table>` (from `gx_config_template_v3`) — expected shape:**
1. Import `great_expectations`; run on the `gx_configurations` Spark Environment.
2. Build the GX **context** (Fabric/Spark-backed) and register a **data source**
   pointing at the target Lakehouse layer.
3. Parameterize: table name, layer, thresholds (so the same template scales).
4. Define an **expectation suite** — column-level (`not_null`, `in_set`,
   `unique`, `between`, `match_regex`) and table-level (row-count, schema,
   referential) expectations.
5. Persist the suite so `gx_intg_<table>` can load it by name.

**`gx_intg_<table>` (from `gx_intg_template_v4`) — expected shape:**
1. Read the target data at the correct medallion layer.
2. Load the paired suite (by name/param) and run a **validation**.
3. On pass → continue; on fail → route through `validation_failures`
   (log / quarantine / alert).
4. Expose pass/fail to the calling pipeline; be orchestrated by `DAG_gx_intg_10`.
5. Cross-notebook calls likely via `%run` / `notebookutils.notebook.run` and
   `common_functions`.

---

## 6. The multi-agent workflow (created in `.claude/agents/`)

Five agents were created to operate this subsystem. You talk to the
**orchestrator**; it routes to the four specialists.

```
                      ┌───────────────────────────────┐
        you  ───────▶ │  data-quality-orchestrator (A)│  routes & integrates
                      └───────────────┬───────────────┘
             ┌──────────────┬─────────┴────────┬──────────────────┐
             ▼              ▼                  ▼                  ▼
   business-knowledge   gx-configure       gx-intg          resource-manager
      -expert (1)          (2)               (3)                 (4)
   what the data means  define suites   run/integrate suites  cut compute cost
   (row-level, domain)  (gx_config_*)   (gx_intg_*, DAG)      (CU optimization)
```

| # | Agent | File | Owns | Writes? |
|---|---|---|---|---|
| A | **data-quality-orchestrator** | [.claude/agents/data-quality-orchestrator.md](.claude/agents/data-quality-orchestrator.md) | Interpreting the request, planning, routing, integrating results. | No (read-only + delegation) |
| 1 | **business-knowledge-expert** | [.claude/agents/business-knowledge-expert.md](.claude/agents/business-knowledge-expert.md) | Business meaning of data; row-level inspection; turning intent into precise testable rules. | No (read-only data) |
| 2 | **gx-configure** | [.claude/agents/gx-configure.md](.claude/agents/gx-configure.md) | `gx_config_*` notebooks + `gx_configurations` Environment — encoding expectations. | Yes (config notebooks) |
| 3 | **gx-intg** | [.claude/agents/gx-intg.md](.claude/agents/gx-intg.md) | `gx_intg_*`, `DAG_gx_intg_10`, pipeline integration, `validation_failures`. | Yes (intg notebooks, pipeline runs) |
| 4 | **resource-manager** | [.claude/agents/resource-manager.md](.claude/agents/resource-manager.md) | Reviewing commands/runs for Capacity-Unit savings. | No (review only) |

### Golden path for a new / changed check

```
business-knowledge-expert   →   gx-configure   →   gx-intg   →   resource-manager
   (define the business rule)   (encode as GX)    (integrate)    (sign off compute)
```

The orchestrator enforces two gates: **no check ships without a business
justification (1) and a compute sign-off (4).**

### How to use it

- Address the **orchestrator** with a plain request, e.g.
  *"Add a not-null + valid-set check on `bd_opportunity.status` in Silver"* or
  *"Why is `gx_intg_traits_subjects` failing?"*
- It will plan, delegate to the right specialists (often in parallel), and report
  back what was proposed vs. changed.

---

## 7. Guardrails baked into the agents

- **Environment safety** — all agents operate in **Dev** only; never Test/Prod.
- **Separation of duties** — business meaning (1) ≠ encoding (2) ≠ integration (3)
  ≠ cost (4). No agent silently crosses into another's lane.
- **Cost-awareness everywhere** — read-only agents prefer `LIMIT`/aggregates over
  `SELECT *`; resource-manager is a hard gate before full-table scans or new runs.
- **Naming lockstep** — `gx_config_<table>` ↔ `gx_intg_<table>` suite names and
  parameters must stay aligned; new tables clone the `v3`/`v4` templates.

---

## 8. Known limitation & how to unblock notebook source access

The current Fabric MCP server exposes OneLake blob/DFS, DataFactory, and
`core_create-item` — but **no notebook `getDefinition`** capability, so notebook
Python source is not readable here. To let the agents read/edit real notebook
code, add **one** of:

1. A Fabric MCP tool wrapping `POST /workspaces/{wsId}/items/{itemId}/getDefinition?format=ipynb`.
2. **Fabric CLI** (`fab get "<notebook>.Notebook"`) or the portal export, outside the MCP server.
3. **Git integration** on the workspace — this materializes `notebook-content.py`
   files into a repo the agents can read/edit directly (recommended; also gives
   the Dev→Test→Prod promotion a clean diff/review flow).

Once any of these is in place, the `gx-configure` / `gx-intg` agents can move from
*advising on structure* to *directly editing the notebook source*.

---

## 9. Inventory summary

| Category | Count | Notes |
|---|---|---|
| Lakehouses | 3 | Bronze `DnA`, Silver `DNA_Silver_`, Gold `DNA_Gold` |
| Spark Environments | 2 | `Dev`, `gx_configurations` |
| Pipelines | 17 | incl. Bronze/Silver/Gold/Master_Orchestrator |
| CopyJobs | 3 | source ingestion |
| Notebooks (total) | 169 | — |
| ↳ `gx_config_*` | 67 | expectation definitions |
| ↳ `gx_intg_*` | 72 | expectation execution/integration |
| ↳ other | 30 | transformations, DAG, common_functions, validation_failures, POC_Agent |
| GX-covered domains | bd_, traits_, db_, comtrak_, enrollment/arms, EDCArchive | clinical-trials + business-development |
