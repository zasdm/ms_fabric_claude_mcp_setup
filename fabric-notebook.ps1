<#
.SYNOPSIS
  Read and write Microsoft Fabric notebook CODE via the Fabric REST
  getDefinition / updateDefinition endpoints.

  Fills the gap left by the OneLake-only fabric-local MCP server, which can
  list/create notebook items but cannot read or write their source.

.DESCRIPTION
  Auth reuses the same ambient Azure CLI login the fabric-local MCP server
  uses. Run `az login` once first. No secrets are stored in this script.

.EXAMPLE
  # Export a notebook's code to a local .ipynb
  ./fabric-notebook.ps1 -Action get `
     -Workspace "DnA - Dev - Engineering" `
     -Notebook  "common_functions" `
     -File      ".\common_functions.ipynb"

.EXAMPLE
  # Push edited code back
  ./fabric-notebook.ps1 -Action set `
     -Workspace "DnA - Dev - Engineering" `
     -Notebook  "common_functions" `
     -File      ".\common_functions.ipynb"

.EXAMPLE
  # Use the .py (Fabric git-source) format instead of .ipynb
  ./fabric-notebook.ps1 -Action get -Workspace "DnA - Dev - Engineering" `
     -Notebook "common_functions" -File ".\common_functions.py" -Format py
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('get', 'set')] [string]$Action,
    [Parameter(Mandatory)] [string]$Workspace,   # name or GUID
    [Parameter(Mandatory)] [string]$Notebook,    # name or GUID
    [Parameter(Mandatory)] [string]$File,        # local file path
    [ValidateSet('ipynb', 'py')]   [string]$Format = 'ipynb'
)

$ErrorActionPreference = 'Stop'
$ApiBase  = 'https://api.fabric.microsoft.com/v1'
$Resource = 'https://api.fabric.microsoft.com'

# ---- 1. Token (same ambient auth as the MCP server) ------------------------
function Get-FabricToken {
    try {
        $t = az account get-access-token --resource $Resource --query accessToken -o tsv 2>$null
    } catch { $t = $null }
    if (-not $t) {
        throw "Could not get a token. Run 'az login' first (same login the fabric-local MCP server uses)."
    }
    return $t.Trim()
}

$token   = Get-FabricToken
$headers = @{ Authorization = "Bearer $token" }

function Invoke-Fabric {
    param([string]$Method, [string]$Uri, $Body)
    $args = @{ Method = $Method; Uri = $Uri; Headers = $headers }
    if ($Body) {
        $args.Body        = ($Body | ConvertTo-Json -Depth 20 -Compress)
        $args.ContentType = 'application/json'
    }
    Invoke-WebRequest @args -UseBasicParsing
}

# ---- 2. Resolve workspace + notebook names -> GUIDs ------------------------
function Resolve-Id {
    param([string]$Value, [string]$ListUri, [string]$Kind)
    if ($Value -match '^[0-9a-fA-F-]{36}$') { return $Value }   # already a GUID
    $items = (Invoke-Fabric GET $ListUri).Content | ConvertFrom-Json
    $match = $items.value | Where-Object { $_.displayName -eq $Value }
    if (-not $match)      { throw "$Kind '$Value' not found." }
    if ($match.Count -gt 1) { throw "$Kind '$Value' is ambiguous ($($match.Count) matches). Use the GUID." }
    return $match.id
}

$wsId = Resolve-Id -Value $Workspace -ListUri "$ApiBase/workspaces" -Kind 'Workspace'
$nbId = Resolve-Id -Value $Notebook  -ListUri "$ApiBase/workspaces/$wsId/notebooks" -Kind 'Notebook'
Write-Host "Workspace: $Workspace  ->  $wsId"
Write-Host "Notebook : $Notebook  ->  $nbId"

# LRO poller: Fabric returns 202 + Operation-Location for long ops
function Wait-Lro {
    param($Response)
    if ($Response.StatusCode -ne 202) { return $Response }
    $opUrl = $Response.Headers['Operation-Location']
    if (-not $opUrl) { $opUrl = $Response.Headers['Location'] }
    while ($true) {
        Start-Sleep -Seconds 2
        $op = (Invoke-Fabric GET $opUrl).Content | ConvertFrom-Json
        switch ($op.status) {
            'Succeeded' { return (Invoke-Fabric GET "$opUrl/result") }
            'Failed'    { throw "Operation failed: $($op.error | ConvertTo-Json -Depth 10)" }
            default     { Write-Host "  ...$($op.status)" }
        }
    }
}

$fmtQuery = if ($Format -eq 'ipynb') { '?format=ipynb' } else { '' }
$partPath = if ($Format -eq 'ipynb') { 'notebook-content.ipynb' } else { 'notebook-content.py' }

if ($Action -eq 'get') {
    # ---- 3a. getDefinition ------------------------------------------------
    $resp = Invoke-Fabric POST "$ApiBase/workspaces/$wsId/notebooks/$nbId/getDefinition$fmtQuery"
    $resp = Wait-Lro $resp
    $def  = $resp.Content | ConvertFrom-Json
    $part = $def.definition.parts | Where-Object { $_.path -eq $partPath } | Select-Object -First 1
    if (-not $part) { $part = $def.definition.parts | Where-Object { $_.path -like "*content*" } | Select-Object -First 1 }
    if (-not $part) { throw "No notebook content part found in the definition." }
    $bytes = [Convert]::FromBase64String($part.payload)
    [IO.File]::WriteAllBytes((Resolve-Path -LiteralPath (Split-Path $File -Parent)).Path + '\' + (Split-Path $File -Leaf), $bytes)
    Write-Host "Saved $($bytes.Length) bytes -> $File" -ForegroundColor Green
}
else {
    # ---- 3b. updateDefinition --------------------------------------------
    if (-not (Test-Path -LiteralPath $File)) { throw "File not found: $File" }
    $bytes   = [IO.File]::ReadAllBytes($File)
    $payload = [Convert]::ToBase64String($bytes)
    $body = @{
        definition = @{
            parts = @(
                @{ path = $partPath; payload = $payload; payloadType = 'InlineBase64' }
            )
        }
    }
    $resp = Invoke-Fabric POST "$ApiBase/workspaces/$wsId/notebooks/$nbId/updateDefinition" $body
    $null = Wait-Lro $resp
    Write-Host "Uploaded $($bytes.Length) bytes from $File -> notebook '$Notebook'" -ForegroundColor Green
}
