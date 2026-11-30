<#
.SYNOPSIS
  One-time local setup for Pro-Dox on Windows: tools, Python and Node dependencies.
.DESCRIPTION
  Missing tools are installed with winget only after you confirm (or with -Yes).
  No AI model is downloaded; your agent tool brings its own LLM over MCP.
  -WithOllama installs Ollama and pulls the optional local answer model (PRODOX_LLM_PROVIDER=ollama).
  -WithEmbeddings also pulls the optional embedding model (PRODOX_EMBEDDER=ollama) and implies -WithOllama.
#>
param(
    [switch]$Yes,
    [switch]$WithOllama,
    [switch]$WithEmbeddings
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$AnswerModel = if ($env:PRODOX_ANSWER_MODEL) { $env:PRODOX_ANSWER_MODEL } else { 'qwen3:4b' }
$EmbedModel = if ($env:PRODOX_EMBED_MODEL) { $env:PRODOX_EMBED_MODEL } else { 'embeddinggemma' }

function Test-Command([string]$Name) {
    return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Update-SessionPath {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = "$machine;$user"
}

function Confirm-Action([string]$Question) {
    if ($Yes) { return $true }
    $answer = Read-Host "$Question [y/N]"
    return $answer -match '^(y|yes)$'
}

function Install-Tool([string]$Command, [string]$WingetId, [string]$Label) {
    if (Test-Command $Command) {
        Write-Host "  ok       $Label"
        return
    }
    if (-not (Test-Command 'winget')) {
        throw "$Label is missing and winget is not available. Install $Label manually, then rerun this script."
    }
    if (-not (Confirm-Action "$Label is missing. Install it with winget ($WingetId)?")) {
        throw "$Label is required. Install it with: winget install --id $WingetId -e"
    }
    winget install --id $WingetId -e --accept-source-agreements --accept-package-agreements
    if ($LASTEXITCODE -ne 0) { throw "winget could not install $Label (exit $LASTEXITCODE)" }
    Update-SessionPath
    if (-not (Test-Command $Command)) {
        throw "$Label was installed but is not on PATH yet. Open a new terminal and rerun this script."
    }
}

function Invoke-Step([string]$Dir, [string]$Description, [scriptblock]$Action) {
    Write-Host "==> $Description"
    Push-Location (Join-Path $Root $Dir)
    try {
        & $Action
        if ($LASTEXITCODE -ne 0) { throw "$Description failed (exit $LASTEXITCODE)" }
    }
    finally {
        Pop-Location
    }
}

function Wait-Ollama {
    for ($i = 0; $i -lt 30; $i++) {
        try {
            ollama list *> $null
            if ($LASTEXITCODE -eq 0) { return $true }
        }
        catch {
            # Windows PowerShell 5.1 turns native stderr into an error while the server is still starting.
        }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

Write-Host '==> Checking tools'
Install-Tool 'git' 'Git.Git' 'Git'
Install-Tool 'uv' 'astral-sh.uv' 'uv'
Install-Tool 'node' 'OpenJS.NodeJS.LTS' 'Node.js'

Invoke-Step 'server' 'Installing Python dependencies (uv sync)' { uv sync }
Invoke-Step 'web' 'Installing reader dependencies (npm ci)' { npm ci }

Write-Host '==> No AI model is downloaded; your agent tool brings its own LLM over MCP.'
if ($WithOllama -or $WithEmbeddings) {
    if (-not (Test-Command 'ollama')) {
        if (Test-Command 'winget') {
            if (Confirm-Action 'Ollama (free local AI) is missing. Install it with winget (Ollama.Ollama)?') {
                winget install --id Ollama.Ollama -e --accept-source-agreements --accept-package-agreements
                Update-SessionPath
            }
        }
        else {
            Write-Host '  Install Ollama from https://ollama.com/download to enable local AI answers.'
        }
    }
    if (Test-Command 'ollama') {
        if (-not (Wait-Ollama)) {
            Write-Host '==> Starting Ollama in the background'
            Start-Process -FilePath 'ollama' -ArgumentList 'serve' -WindowStyle Hidden
        }
        if (Wait-Ollama) {
            $models = @($AnswerModel)
            if ($WithEmbeddings) { $models += $EmbedModel }
            foreach ($m in $models) {
                Write-Host "==> ollama pull $m"
                ollama pull $m
                if ($LASTEXITCODE -ne 0) { Write-Warning "Could not pull $m; answers stay extractive until it is available." }
            }
        }
        else {
            Write-Warning "Ollama did not start; answers stay extractive. Start it, then run: ollama pull $AnswerModel"
        }
    }
    else {
        Write-Warning 'Ollama is not installed; answers stay extractive with citations.'
    }
}

Write-Host '==> Doctor'
Push-Location (Join-Path $Root 'server')
try {
    uv run python scripts/doctor.py
    $doctorExit = $LASTEXITCODE
}
finally {
    Pop-Location
}
if ($doctorExit -ne 0) { exit $doctorExit }
Write-Host 'Setup finished. Start Pro-Dox with: powershell -ExecutionPolicy Bypass -File scripts\start.ps1'
Write-Host 'Connect your agent tool (Claude Code, Cursor, Antigravity) with: cd server; uv run prodox mcp-config --project <id>'
