<#
.SYNOPSIS
  Canonical one-command installer for the Fabric AI Agentic Workflow.

  Sets up EVERYTHING a machine needs so Claude Code can drive Microsoft Fabric
  through a named agent roster:

    MCP servers (3):
      1. fabric-local     - Microsoft's official Fabric MCP (npx, no install)
      2. fabric-tools     - our Node server: notebooks + any artifact definition + SQL
      3. powerbi-modeling - Microsoft's Power BI Modeling exe (semantic models over XMLA)

    Agents:  14 subagents in .claude/agents/ (travel with the repo)
    Skills:  community/ knowledge base (cloned by this script if missing)

  Resolves every machine-specific path automatically and writes .mcp.json.

.DESCRIPTION
  Auth (no secrets stored):
    - fabric-local + fabric-tools reuse your Azure CLI login  -> run `az login` once.
    - powerbi-modeling uses an interactive browser sign-in on first use (MSAL).

.PARAMETER Target
  Where to write .mcp.json. Default: the repo root (this folder).

.PARAMETER Force
  Overwrite an existing .mcp.json without prompting.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\setup.ps1
#>
[CmdletBinding()]
param(
    [string]$Target = $PSScriptRoot,
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
function Ok($m)   { Write-Host "  [ok]   $m" -ForegroundColor Green }
function Warn($m) { Write-Host "  [warn] $m" -ForegroundColor Yellow }
function Info($m) { Write-Host "  $m" }
function Step($m) { Write-Host "`n$m" -ForegroundColor Cyan }

Write-Host "=== Fabric AI Agentic Workflow setup ===" -ForegroundColor Cyan
Info "Repo root: $Root"

# --- 1. Prerequisites ------------------------------------------------------
Step "1. Prerequisites"
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { throw "Node.js not found. Install Node 18+ from https://nodejs.org and re-run." }
$nodeVer = (& node --version).TrimStart('v')
if ([int]($nodeVer.Split('.')[0]) -lt 18) { throw "Node $nodeVer found; 18+ required (global fetch)." }
Ok "Node $nodeVer"
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw "npm not found (ships with Node)." }
Ok "npm $(& npm --version)"

$git = Get-Command git -ErrorAction SilentlyContinue
if ($git) { Ok "git $((& git --version).Replace('git version',''))".Trim() } else { Warn "git not found - cannot auto-clone community skills." }

if (Get-Command az -ErrorAction SilentlyContinue) {
    Ok "Azure CLI present"
    try {
        $acct = (& az account show -o json 2>$null) | ConvertFrom-Json
        if ($acct) { Ok "Signed in as $($acct.user.name)" } else { Warn "Not logged in. Run: az login" }
    } catch { Warn "Azure CLI installed but not logged in. Run: az login" }
} else {
    Warn "Azure CLI (az) not found. fabric-local + fabric-tools need it: https://aka.ms/installazurecliwindows"
}

# --- 2. fabric-tools dependencies -----------------------------------------
Step "2. fabric-tools server dependencies"
$ToolsDir = Join-Path $Root 'fabric-notebook-mcp'
$ServerJs = Join-Path $ToolsDir 'server.mjs'
if (-not (Test-Path -LiteralPath $ServerJs)) { throw "server.mjs missing at $ServerJs (repo incomplete?)." }
Push-Location $ToolsDir
try {
    & npm install --no-audit --no-fund --loglevel=error
    if ($LASTEXITCODE -ne 0) { throw "npm install failed in $ToolsDir" }
    & node --check server.mjs
    if ($LASTEXITCODE -ne 0) { throw "server.mjs failed syntax check" }
    Ok "Installed + syntax OK"
} finally { Pop-Location }

# --- 3. community skills ----------------------------------------------------
Step "3. Community skills (community/)"
$CommunityDir = Join-Path $Root 'community'
$repos = @(
    @{ name='skills-for-fabric';            url='https://github.com/microsoft/skills-for-fabric.git' },
    @{ name='power-bi-agentic-development';  url='https://github.com/data-goblin/power-bi-agentic-development.git' }
)
if (-not (Test-Path -LiteralPath $CommunityDir)) { New-Item -ItemType Directory -Force -Path $CommunityDir | Out-Null }
foreach ($r in $repos) {
    $dest = Join-Path $CommunityDir $r.name
    # Present = directory exists and is non-empty (structure differs per repo)
    $present = (Test-Path -LiteralPath $dest) -and ((Get-ChildItem -LiteralPath $dest -Force -ErrorAction SilentlyContinue | Select-Object -First 1) -ne $null)
    if ($present) { Ok "$($r.name) present"; continue }
    if (-not $git) { Warn "$($r.name) missing and git unavailable - agents lose their skill knowledge until added."; continue }
    Info "cloning $($r.name)..."
    & git clone --depth 1 --quiet $r.url $dest
    if ($LASTEXITCODE -eq 0) { Ok "$($r.name) cloned" } else { Warn "clone of $($r.name) failed (exit $LASTEXITCODE)" }
}

# --- 4. agents -------------------------------------------------------------
Step "4. Agents (.claude/agents/)"
$AgentsDir = Join-Path $Root '.claude\agents'
if (Test-Path -LiteralPath $AgentsDir) {
    $count = (Get-ChildItem -LiteralPath $AgentsDir -Filter *.md | Where-Object { $_.Name -ne 'README.md' }).Count
    Ok "$count agent definitions found"
} else { Warn ".claude/agents not found - agents will be unavailable." }

# --- 5. Power BI Modeling exe ----------------------------------------------
Step "5. Power BI Modeling MCP extension"
$searchRoots = @(
    (Join-Path $env:USERPROFILE '.vscode\extensions'),
    (Join-Path $env:USERPROFILE '.vscode-insiders\extensions'),
    (Join-Path $env:USERPROFILE '.cursor\extensions')
) | Where-Object { Test-Path -LiteralPath $_ }
$pbiExe = $null
foreach ($sr in $searchRoots) {
    $hit = Get-ChildItem -LiteralPath $sr -Directory -Filter 'analysis-services.powerbi-modeling-mcp-*' -ErrorAction SilentlyContinue |
           Sort-Object Name -Descending |
           ForEach-Object { Join-Path $_.FullName 'server\powerbi-modeling-mcp.exe' } |
           Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if ($hit) { $pbiExe = $hit; break }
}
if ($pbiExe) { Ok "Found: $pbiExe" }
else { Warn "Not found. Install VS Code extension 'analysis-services.powerbi-modeling-mcp' and re-run. Config written without it." }

# --- 6. write .mcp.json ----------------------------------------------------
Step "6. Writing .mcp.json"
$servers = [ordered]@{
    'fabric-local' = @{ command='npx'; args=@('-y','@microsoft/fabric-mcp@latest','server','start','--mode','all') }
    'fabric-tools' = @{ command='node'; args=@($ServerJs) }
}
if ($pbiExe) { $servers['powerbi-modeling'] = @{ command=$pbiExe; args=@('--start') } }
$config = @{ mcpServers = $servers }

if (-not (Test-Path -LiteralPath $Target)) { New-Item -ItemType Directory -Force -Path $Target | Out-Null }
$outFile = Join-Path $Target '.mcp.json'
if ((Test-Path -LiteralPath $outFile) -and -not $Force) {
    Warn "$outFile exists. Re-run with -Force to overwrite. Writing .mcp.json.new instead."
    $outFile = Join-Path $Target '.mcp.json.new'
}
$config | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $outFile -Encoding utf8
Ok "Wrote $outFile"

# --- summary ---------------------------------------------------------------
Step "Done."
Info "MCP servers: fabric-local, fabric-tools$(if($pbiExe){', powerbi-modeling'}else{'  (powerbi-modeling SKIPPED)'})"
Write-Host "`nNext steps:" -ForegroundColor Cyan
Info "  1. az login   (if not already)"
Info "  2. Reload Claude Code in this folder."
Info "  3. First semantic-model call opens a one-time browser sign-in (powerbi-modeling)."
Info "  4. Try it: ask Claude to 'use fabric-explorer to list my workspaces'."
