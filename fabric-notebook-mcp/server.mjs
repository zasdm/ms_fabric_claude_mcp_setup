#!/usr/bin/env node
/**
 * fabric-notebook-mcp
 *
 * A tiny, zero-dependency MCP server (stdio / newline-delimited JSON-RPC 2.0)
 * that adds READ / WRITE / LIST for Microsoft Fabric NOTEBOOK CODE via the
 * Fabric REST getDefinition / updateDefinition endpoints.
 *
 * Fills the gap in the OneLake-only fabric-local MCP server, which can list and
 * create notebook items but cannot read or write their source.
 *
 * Auth: reuses the same ambient Azure CLI login as fabric-local.
 *   -> run `az login` once. No secrets stored.
 *
 * Requires Node 18+ (uses global fetch).
 */

import { spawn } from "node:child_process";

const API_BASE = "https://api.fabric.microsoft.com/v1";
const RESOURCE = "https://api.fabric.microsoft.com";      // Fabric REST audience
const SQL_RESOURCE = "https://database.windows.net/";      // Fabric SQL endpoint (TDS) audience
const SERVER_INFO = { name: "fabric-tools-mcp", version: "1.2.0" };

// ---------------------------------------------------------------- logging
// NEVER write to stdout except protocol messages. Diagnostics go to stderr.
const log = (...a) => process.stderr.write("[fabric-notebook-mcp] " + a.join(" ") + "\n");

// ---------------------------------------------------------------- auth
// One token per resource audience (Fabric REST vs SQL/TDS), cached ~45 min.
const _tokenCache = new Map(); // resource -> { value, exp }
async function getToken(resource = RESOURCE) {
  const now = Date.now();
  const hit = _tokenCache.get(resource);
  if (hit && now < hit.exp) return hit.value;
  const token = await new Promise((resolve, reject) => {
    // az is az.cmd on Windows -> use shell so PATH resolution works cross-platform
    const p = spawn(
      "az",
      ["account", "get-access-token", "--resource", resource, "--query", "accessToken", "-o", "tsv"],
      { shell: true }
    );
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code === 0 && out.trim()) resolve(out.trim());
      else reject(new Error("az token failed. Run `az login` first. " + err.trim()));
    });
  });
  _tokenCache.set(resource, { value: token, exp: now + 45 * 60 * 1000 });
  return token;
}

// ---------------------------------------------------------------- REST helper
async function fabric(method, url, body) {
  const token = await getToken();
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

// Fabric long-running-operation polling: 202 -> poll Operation-Location -> result
async function waitLro(res) {
  if (res.status !== 202) return res;
  const opUrl = res.headers.get("operation-location") || res.headers.get("location");
  if (!opUrl) throw new Error("202 with no Operation-Location header");
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const opRes = await fabric("GET", opUrl);
    const op = await opRes.json();
    if (op.status === "Succeeded") return fabric("GET", opUrl.replace(/\/$/, "") + "/result");
    if (op.status === "Failed") throw new Error("Operation failed: " + JSON.stringify(op.error));
  }
  throw new Error("Operation timed out after ~2 minutes");
}

async function jsonOrThrow(res, what) {
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`${what} -> HTTP ${res.status} ${res.statusText} ${txt}`.trim());
  }
  return res.json();
}

// ---------------------------------------------------------------- name -> id
const isGuid = (s) => /^[0-9a-fA-F-]{36}$/.test(s);

async function resolveWorkspace(nameOrId) {
  if (isGuid(nameOrId)) return nameOrId;
  const data = await jsonOrThrow(await fabric("GET", `${API_BASE}/workspaces`), "list workspaces");
  const matches = (data.value || []).filter((w) => w.displayName === nameOrId);
  if (matches.length === 0) throw new Error(`Workspace '${nameOrId}' not found`);
  if (matches.length > 1) throw new Error(`Workspace '${nameOrId}' is ambiguous; pass the GUID`);
  return matches[0].id;
}

async function resolveNotebook(wsId, nameOrId) {
  if (isGuid(nameOrId)) return nameOrId;
  const data = await jsonOrThrow(
    await fabric("GET", `${API_BASE}/workspaces/${wsId}/notebooks`),
    "list notebooks"
  );
  const matches = (data.value || []).filter((n) => n.displayName === nameOrId);
  if (matches.length === 0) throw new Error(`Notebook '${nameOrId}' not found in workspace`);
  if (matches.length > 1) throw new Error(`Notebook '${nameOrId}' is ambiguous; pass the GUID`);
  return matches[0].id;
}

const partPathFor = (fmt) => (fmt === "py" ? "notebook-content.py" : "notebook-content.ipynb");
const b64decode = (s) => Buffer.from(s, "base64").toString("utf8");
const b64encode = (s) => Buffer.from(s, "utf8").toString("base64");

// ---------------------------------------------------------------- tool impls
async function listNotebooks({ workspace }) {
  const wsId = await resolveWorkspace(workspace);
  const data = await jsonOrThrow(
    await fabric("GET", `${API_BASE}/workspaces/${wsId}/notebooks`),
    "list notebooks"
  );
  const rows = (data.value || []).map((n) => `${n.displayName}\t${n.id}`);
  return `${rows.length} notebooks in '${workspace}':\nname\tid\n${rows.join("\n")}`;
}

async function readNotebook({ workspace, notebook, format = "ipynb" }) {
  const wsId = await resolveWorkspace(workspace);
  const nbId = await resolveNotebook(wsId, notebook);
  const q = format === "ipynb" ? "?format=ipynb" : "";
  let res = await fabric("POST", `${API_BASE}/workspaces/${wsId}/notebooks/${nbId}/getDefinition${q}`);
  res = await waitLro(res);
  const def = await jsonOrThrow(res, "getDefinition");
  const want = partPathFor(format);
  const parts = def.definition?.parts || [];
  const part =
    parts.find((p) => p.path === want) ||
    parts.find((p) => /content/i.test(p.path));
  if (!part) throw new Error("No notebook content part found in definition");
  return b64decode(part.payload);
}

async function createNotebook({ workspace, displayName, content, description, format = "ipynb" }) {
  if (typeof displayName !== "string" || !displayName.trim())
    throw new Error("`displayName` is required");
  const wsId = await resolveWorkspace(workspace);
  const body = { displayName };
  if (description) body.description = description;
  if (typeof content === "string" && content.length > 0) {
    body.definition = {
      parts: [{ path: partPathFor(format), payload: b64encode(content), payloadType: "InlineBase64" }],
    };
  }
  let res = await fabric("POST", `${API_BASE}/workspaces/${wsId}/notebooks`, body);
  res = await waitLro(res);
  const created = await jsonOrThrow(res, "create notebook");
  const id = created.id || created.objectId || "(id not returned)";
  return `Created notebook '${displayName}' -> ${id}${content ? ` (${content.length} chars)` : " (empty)"}.`;
}

async function writeNotebook({ workspace, notebook, content, format = "ipynb" }) {
  if (typeof content !== "string" || content.length === 0)
    throw new Error("`content` (the full notebook source) is required");
  const wsId = await resolveWorkspace(workspace);
  const nbId = await resolveNotebook(wsId, notebook);
  const body = {
    definition: {
      parts: [{ path: partPathFor(format), payload: b64encode(content), payloadType: "InlineBase64" }],
    },
  };
  let res = await fabric(
    "POST",
    `${API_BASE}/workspaces/${wsId}/notebooks/${nbId}/updateDefinition`,
    body
  );
  res = await waitLro(res);
  if (!res.ok && res.status !== 200) {
    const txt = await res.text().catch(() => "");
    throw new Error(`updateDefinition -> HTTP ${res.status} ${txt}`.trim());
  }
  return `Updated notebook '${notebook}' (${content.length} chars, format=${format}).`;
}

// ---------------------------------------------------------------- generic items (ANY artifact type)
// Fabric's /items/{id}/getDefinition + /updateDefinition work for every
// definition-backed artifact (pipelines, copyjobs, environments, reflex,
// lakehouse metadata, semantic models, ...) — the SAME base64-parts + LRO
// mechanism as notebooks, just not notebook-specific. SQLEndpoint & Warehouse
// have no definition (query them via SQL instead).

async function listItems(wsId) {
  const data = await jsonOrThrow(await fabric("GET", `${API_BASE}/workspaces/${wsId}/items`), "list items");
  return data.value || [];
}

// Resolve a name-or-GUID (optionally scoped by type) to the full item record.
async function resolveItem(wsId, nameOrId, type) {
  const items = await listItems(wsId);
  if (isGuid(nameOrId)) {
    const byId = items.find((i) => i.id === nameOrId);
    if (!byId) throw new Error(`No item with id ${nameOrId} in workspace`);
    return byId;
  }
  let matches = items.filter((i) => i.displayName === nameOrId);
  if (type) matches = matches.filter((i) => i.type.toLowerCase() === type.toLowerCase());
  if (matches.length === 0)
    throw new Error(`Item '${nameOrId}'${type ? ` of type ${type}` : ""} not found in workspace`);
  if (matches.length > 1)
    throw new Error(
      `Item '${nameOrId}' is ambiguous across types [${matches.map((m) => m.type).join(", ")}]; pass \`type\` or the GUID`
    );
  return matches[0];
}

async function fabricListItems({ workspace, type }) {
  const wsId = await resolveWorkspace(workspace);
  let items = await listItems(wsId);
  if (type) items = items.filter((i) => i.type.toLowerCase() === type.toLowerCase());
  items.sort((a, b) => a.type.localeCompare(b.type) || a.displayName.localeCompare(b.displayName));
  const rows = items.map((i) => `${i.type}\t${i.displayName}\t${i.id}`);
  return `${rows.length} items in '${workspace}'${type ? ` of type ${type}` : ""}:\ntype\tname\tid\n${rows.join("\n")}`;
}

async function getItemDefinition({ workspace, item, type, part, format }) {
  const wsId = await resolveWorkspace(workspace);
  const it = await resolveItem(wsId, item, type);
  const q = format ? `?format=${encodeURIComponent(format)}` : "";
  let res = await fabric("POST", `${API_BASE}/workspaces/${wsId}/items/${it.id}/getDefinition${q}`);
  res = await waitLro(res);
  const def = await jsonOrThrow(res, "getDefinition");
  const parts = def.definition?.parts || [];
  if (part) {
    const p = parts.find((x) => x.path === part) || parts.find((x) => x.path.includes(part));
    if (!p) throw new Error(`Part '${part}' not found. Available: ${parts.map((x) => x.path).join(", ")}`);
    return b64decode(p.payload);
  }
  const header = `${it.type} '${it.displayName}' (${it.id}) — ${parts.length} parts:`;
  const blocks = parts.map((p) => `===== ${p.path} =====\n${b64decode(p.payload)}`);
  return `${header}\n\n${blocks.join("\n\n")}`;
}

async function updateItemDefinition({ workspace, item, type, parts, format }) {
  if (!Array.isArray(parts) || parts.length === 0)
    throw new Error("`parts` must be a non-empty array of { path, content }");
  const wsId = await resolveWorkspace(workspace);
  const it = await resolveItem(wsId, item, type);
  const body = {
    definition: {
      parts: parts.map((p) => {
        if (!p || typeof p.path !== "string" || typeof p.content !== "string")
          throw new Error("each part needs a string `path` and a string `content`");
        return { path: p.path, payload: b64encode(p.content), payloadType: "InlineBase64" };
      }),
    },
  };
  const q = format ? `?format=${encodeURIComponent(format)}` : "";
  let res = await fabric("POST", `${API_BASE}/workspaces/${wsId}/items/${it.id}/updateDefinition${q}`, body);
  res = await waitLro(res);
  if (!res.ok && res.status !== 200) {
    const txt = await res.text().catch(() => "");
    throw new Error(`updateDefinition -> HTTP ${res.status} ${txt}`.trim());
  }
  return `Updated ${it.type} '${it.displayName}' (${parts.length} parts: ${parts.map((p) => p.path).join(", ")}).`;
}

// ---------------------------------------------------------------- lakehouse / warehouse
async function listByType(workspace, plural) {
  const wsId = await resolveWorkspace(workspace);
  const data = await jsonOrThrow(
    await fabric("GET", `${API_BASE}/workspaces/${wsId}/${plural}`),
    `list ${plural}`
  );
  const rows = (data.value || []).map((x) => `${x.displayName}\t${x.id}`);
  return { wsId, rows, items: data.value || [] };
}

async function listLakehouses({ workspace }) {
  const { rows } = await listByType(workspace, "lakehouses");
  return `${rows.length} lakehouses in '${workspace}':\nname\tid\n${rows.join("\n")}`;
}
async function listWarehouses({ workspace }) {
  const { rows } = await listByType(workspace, "warehouses");
  return `${rows.length} warehouses in '${workspace}':\nname\tid\n${rows.join("\n")}`;
}

// Resolve the SQL endpoint (server + database + writability) for a lakehouse or warehouse.
async function resolveSqlEndpoint(wsId, item, type) {
  // Warehouse: read/write T-SQL. connectionString on the item; db = displayName.
  async function tryWarehouse() {
    const data = await jsonOrThrow(await fabric("GET", `${API_BASE}/workspaces/${wsId}/warehouses`), "list warehouses");
    const wh = (data.value || []).find((w) => w.displayName === item || w.id === item);
    if (!wh) return null;
    const server = wh.properties?.connectionString;
    if (!server) throw new Error(`Warehouse '${item}' has no connectionString yet (still provisioning?)`);
    return { server, database: wh.displayName, writable: true, kind: "warehouse" };
  }
  // Lakehouse: read-only SQL analytics endpoint. connectionString under sqlEndpointProperties.
  async function tryLakehouse() {
    const data = await jsonOrThrow(await fabric("GET", `${API_BASE}/workspaces/${wsId}/lakehouses`), "list lakehouses");
    const lh = (data.value || []).find((l) => l.displayName === item || l.id === item);
    if (!lh) return null;
    const sep = lh.properties?.sqlEndpointProperties;
    if (!sep?.connectionString) throw new Error(`Lakehouse '${item}' SQL endpoint not provisioned yet`);
    return { server: sep.connectionString, database: lh.displayName, writable: false, kind: "lakehouse" };
  }
  let ep = null;
  if (type === "warehouse") ep = await tryWarehouse();
  else if (type === "lakehouse") ep = await tryLakehouse();
  else ep = (await tryWarehouse()) || (await tryLakehouse()); // auto-detect
  if (!ep) throw new Error(`'${item}' not found as a warehouse or lakehouse in the workspace`);
  return ep;
}

async function sqlQuery({ workspace, item, type, query, database }) {
  if (typeof query !== "string" || !query.trim()) throw new Error("`query` (T-SQL) is required");
  const wsId = await resolveWorkspace(workspace);
  const ep = await resolveSqlEndpoint(wsId, item, type);

  const isWrite = /^\s*(insert|update|delete|merge|create|drop|alter|truncate|exec)\b/i.test(query);
  if (isWrite && !ep.writable) {
    throw new Error(
      `'${item}' is a ${ep.kind} — its SQL endpoint is READ-ONLY. Write T-SQL only works against a Warehouse. ` +
      `To write Lakehouse tables, use a Spark notebook or pipeline.`
    );
  }

  const token = await getToken(SQL_RESOURCE);
  const { default: sql } = await import("mssql"); // lazy: notebook tools work even without driver
  const pool = new sql.ConnectionPool({
    server: ep.server,
    database: database || ep.database,
    options: { encrypt: true, trustServerCertificate: false, enableArithAbort: true },
    authentication: { type: "azure-active-directory-access-token", options: { token } },
    connectionTimeout: 30000,
    requestTimeout: 120000,
  });
  try {
    try {
      await pool.connect();
    } catch (e) {
      if (e.code === "ESOCKET" || /socket hang up|ETIMEOUT|ECONNRESET/i.test(e.message)) {
        throw new Error(
          `Could not open a SQL session to ${ep.server} (${e.message}). ` +
          `Fabric SQL endpoints use the Redirect policy: after connecting on 1433 the session moves to a dynamic ` +
          `port in 11000-11999. Your network appears to block that range. Ask IT to allow OUTBOUND TCP 1433 AND ` +
          `11000-11999 to the Fabric SQL gateway, or run from a network/host (e.g. an Azure VM or VPN) that permits it.`
        );
      }
      throw e;
    }
    const result = await pool.request().query(query);
    const sets = (result.recordsets || []).map((rs, i) => {
      if (!rs.length) return `-- result set ${i}: 0 rows`;
      const cols = Object.keys(rs[0]);
      const preview = rs.slice(0, 200);
      const header = cols.join("\t");
      const body = preview.map((row) => cols.map((c) => fmtCell(row[c])).join("\t")).join("\n");
      const more = rs.length > 200 ? `\n-- (${rs.length - 200} more rows truncated)` : "";
      return `-- result set ${i}: ${rs.length} rows\n${header}\n${body}${more}`;
    });
    const affected = (result.rowsAffected || []).reduce((a, b) => a + b, 0);
    const out = sets.length ? sets.join("\n\n") : `OK. rows affected: ${affected}`;
    return `[${ep.kind}: ${item} / db=${database || ep.database}]\n${out}`;
  } finally {
    await pool.close().catch(() => {});
  }
}

function fmtCell(v) {
  if (v === null || v === undefined) return "NULL";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

// ---------------------------------------------------------------- tool registry
const TOOLS = [
  {
    name: "fabric_list_notebooks",
    description:
      "List all notebooks (name + id) in a Microsoft Fabric workspace. Accepts a workspace name or GUID.",
    inputSchema: {
      type: "object",
      properties: { workspace: { type: "string", description: "Workspace name or GUID" } },
      required: ["workspace"],
    },
    handler: listNotebooks,
  },
  {
    name: "fabric_read_notebook",
    description:
      "Read a Fabric notebook's source code. Returns the full notebook (ipynb JSON by default, or .py). Accepts workspace/notebook names or GUIDs.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string", description: "Workspace name or GUID" },
        notebook: { type: "string", description: "Notebook name or GUID" },
        format: { type: "string", enum: ["ipynb", "py"], description: "Definition format (default ipynb)" },
      },
      required: ["workspace", "notebook"],
    },
    handler: readNotebook,
  },
  {
    name: "fabric_write_notebook",
    description:
      "Overwrite a Fabric notebook's source code with `content` (the FULL notebook source). Replaces the whole definition, so read first, edit, then write. Accepts workspace/notebook names or GUIDs.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string", description: "Workspace name or GUID" },
        notebook: { type: "string", description: "Notebook name or GUID" },
        content: { type: "string", description: "Full notebook source (ipynb JSON or .py) to upload" },
        format: { type: "string", enum: ["ipynb", "py"], description: "Definition format (default ipynb)" },
      },
      required: ["workspace", "notebook", "content"],
    },
    handler: writeNotebook,
  },
  {
    name: "fabric_create_notebook",
    description:
      "Create a NEW Fabric notebook in a workspace. Optionally seed it with `content` (full notebook source); omit to create an empty notebook. Accepts a workspace name or GUID.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string", description: "Workspace name or GUID" },
        displayName: { type: "string", description: "Name for the new notebook" },
        content: { type: "string", description: "Optional full notebook source (ipynb JSON or .py) to seed it with" },
        description: { type: "string", description: "Optional item description" },
        format: { type: "string", enum: ["ipynb", "py"], description: "Definition format of `content` (default ipynb)" },
      },
      required: ["workspace", "displayName"],
    },
    handler: createNotebook,
  },
  {
    name: "fabric_list_items",
    description:
      "List ALL items in a Fabric workspace (any type: DataPipeline, CopyJob, Environment, Lakehouse, Notebook, Reflex, SemanticModel, SQLEndpoint, ...) as type/name/id. Optionally filter by `type`. Use this to discover artifacts, then read/edit them with fabric_get_item_definition / fabric_update_item_definition.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string", description: "Workspace name or GUID" },
        type: { type: "string", description: "Optional item type filter, e.g. DataPipeline, Environment, CopyJob, Reflex, SemanticModel" },
      },
      required: ["workspace"],
    },
    handler: fabricListItems,
  },
  {
    name: "fabric_get_item_definition",
    description:
      "Read the DEFINITION (source) of ANY definition-backed Fabric artifact — DataPipeline (pipeline-content.json), CopyJob, Environment (Spark compute + libraries yml), Lakehouse metadata, Reflex/Activator (ReflexEntities.json), SemanticModel, etc. Returns every part decoded as text (or just one part if `part` is given). For SemanticModel pass format='TMSL' or 'TMDL'. SQLEndpoint/Warehouse have no definition — query them via fabric_sql_query. `item` is a name or GUID; pass `type` to disambiguate a name shared across types.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string", description: "Workspace name or GUID" },
        item: { type: "string", description: "Item name or GUID" },
        type: { type: "string", description: "Optional item type to disambiguate (e.g. DataPipeline)" },
        part: { type: "string", description: "Optional: return only this part's content (exact path or substring), e.g. pipeline-content.json" },
        format: { type: "string", description: "Optional definition format, e.g. TMSL or TMDL for SemanticModel, ipynb for Notebook" },
      },
      required: ["workspace", "item"],
    },
    handler: getItemDefinition,
  },
  {
    name: "fabric_update_item_definition",
    description:
      "Overwrite the DEFINITION of ANY definition-backed Fabric artifact (pipeline, copyjob, environment, reflex, semantic model, ...). REPLACES THE ENTIRE definition, so ALWAYS call fabric_get_item_definition first, modify only the part(s) you need, then send back ALL parts you received. `parts` is an array of { path, content } where content is the full UTF-8 text of that part. Pass `type` to disambiguate a name shared across types; `format` for SemanticModel (TMSL/TMDL).",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string", description: "Workspace name or GUID" },
        item: { type: "string", description: "Item name or GUID" },
        type: { type: "string", description: "Optional item type to disambiguate" },
        parts: {
          type: "array",
          description: "Full set of definition parts to write. Each: { path, content }. Include every part from get, editing only what you changed.",
          items: {
            type: "object",
            properties: {
              path: { type: "string", description: "Part path, e.g. pipeline-content.json" },
              content: { type: "string", description: "Full UTF-8 content of the part" },
            },
            required: ["path", "content"],
          },
        },
        format: { type: "string", description: "Optional definition format (TMSL/TMDL for SemanticModel)" },
      },
      required: ["workspace", "item", "parts"],
    },
    handler: updateItemDefinition,
  },
  {
    name: "fabric_list_lakehouses",
    description: "List all lakehouses (name + id) in a Fabric workspace. Accepts a workspace name or GUID.",
    inputSchema: {
      type: "object",
      properties: { workspace: { type: "string", description: "Workspace name or GUID" } },
      required: ["workspace"],
    },
    handler: listLakehouses,
  },
  {
    name: "fabric_list_warehouses",
    description: "List all warehouses (name + id) in a Fabric workspace. Accepts a workspace name or GUID.",
    inputSchema: {
      type: "object",
      properties: { workspace: { type: "string", description: "Workspace name or GUID" } },
      required: ["workspace"],
    },
    handler: listWarehouses,
  },
  {
    name: "fabric_sql_query",
    description:
      "Run a T-SQL query against the SQL endpoint of a Fabric Lakehouse or Warehouse and return the rows. " +
      "Lakehouse endpoints are READ-ONLY (SELECT); Warehouse endpoints support read AND write (INSERT/UPDATE/CREATE/etc). " +
      "`item` accepts a lakehouse/warehouse name or GUID (auto-detected). Use this to read lakehouse tables via SQL, " +
      "and to read/write warehouse data.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string", description: "Workspace name or GUID" },
        item: { type: "string", description: "Lakehouse or Warehouse name or GUID" },
        type: { type: "string", enum: ["lakehouse", "warehouse"], description: "Optional; auto-detected if omitted" },
        query: { type: "string", description: "T-SQL to execute" },
        database: { type: "string", description: "Optional database name override (defaults to the item name)" },
      },
      required: ["workspace", "item", "query"],
    },
    handler: sqlQuery,
  },
];

// ---------------------------------------------------------------- JSON-RPC / MCP
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}
function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}
function replyError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

let pending = 0;
let stdinEnded = false;
function maybeExit() {
  if (stdinEnded && pending === 0) process.exit(0);
}

async function handle(msg) {
  const { id, method, params } = msg;
  // notifications (no id) -> no response
  if (id === undefined || id === null) return;

  try {
    switch (method) {
      case "initialize":
        return reply(id, {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        });
      case "ping":
        return reply(id, {});
      case "tools/list":
        return reply(id, {
          tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
        });
      case "tools/call": {
        const tool = TOOLS.find((t) => t.name === params?.name);
        if (!tool) return replyError(id, -32602, `Unknown tool: ${params?.name}`);
        try {
          const text = await tool.handler(params.arguments || {});
          return reply(id, { content: [{ type: "text", text }] });
        } catch (e) {
          // Tool-level error surfaced to the model, not a protocol error
          return reply(id, { content: [{ type: "text", text: "ERROR: " + e.message }], isError: true });
        }
      }
      default:
        return replyError(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    replyError(id, -32603, e.message);
  }
}

// ---------------------------------------------------------------- stdio loop
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      log("skipping non-JSON line");
      continue;
    }
    pending++;
    Promise.resolve(handle(msg)).finally(() => {
      pending--;
      maybeExit();
    });
  }
});
process.stdin.on("end", () => {
  stdinEnded = true;
  maybeExit();
});

log("started (stdio). tools: " + TOOLS.map((t) => t.name).join(", "));
