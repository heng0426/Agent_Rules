<#
.SYNOPSIS
    Assemble Agent_Rules Windows Release assets and generate release-manifest.json.
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\release.ps1
    powershell -ExecutionPolicy Bypass -File .\scripts\release.ps1 -DeployLocalDir "D:\Tools\HengApps\Agent_Rules"
    powershell -ExecutionPolicy Bypass -File .\scripts\release.ps1 -Changelog "新增软件内升级与代理设置" -Publish
#>
[CmdletBinding()]
param(
    [string]$Repo = "heng0426/Agent_Rules",
    [string]$Tag = "",
    [string]$WindowsExe = "D:\Develop\Build\cargo-target\agent-rules\release\AgentRules.exe",
    [string]$OutDir = "",
    [string[]]$Changelog = @(),
    [string]$DeployLocalDir = "",
    [switch]$Publish
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if ([string]::IsNullOrWhiteSpace($OutDir)) {
    $OutDir = Join-Path $RepoRoot "dist\release"
}

function Get-FileMagicHex([string]$Path, [int]$Count) {
    $stream = [System.IO.File]::OpenRead($Path)
    try {
        $buf = New-Object byte[] $Count
        $read = $stream.Read($buf, 0, $Count)
        if ($read -lt $Count) { return "" }
        return ([System.BitConverter]::ToString($buf) -replace "-", "").ToLowerInvariant()
    } finally {
        $stream.Dispose()
    }
}

function Write-Utf8NoBom([string]$Path, [string]$Text) {
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $Text, $utf8)
}

$tauriConfPath = Join-Path $RepoRoot "src-tauri\tauri.conf.json"
$tauriConf = Get-Content -Path $tauriConfPath -Raw -Encoding UTF8 | ConvertFrom-Json
$winVersion = "$($tauriConf.version)".Trim()

if ([string]::IsNullOrWhiteSpace($Tag)) {
    $Tag = "v$winVersion"
}

if (-not (Test-Path $WindowsExe)) {
    throw "Windows release binary not found: $WindowsExe (run 'npm.cmd run tauri -- build --no-bundle' first)"
}
$magic = Get-FileMagicHex -Path $WindowsExe -Count 2
if ($magic -ne "4d5a") {
    throw "Invalid PE header in Windows binary: $WindowsExe"
}

New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
$exeFileName = "AgentRules.exe"
$winDest = Join-Path $OutDir $exeFileName
Copy-Item -Path $WindowsExe -Destination $winDest -Force
$winSha = (Get-FileHash -Path $winDest -Algorithm SHA256).Hash.ToLowerInvariant()
$winSize = (Get-Item -Path $winDest).Length

$manifest = [ordered]@{
    schemaVersion  = 1
    releaseVersion = $winVersion
    publishedAt    = (Get-Date).ToString("yyyy-MM-dd")
    changelog      = @($Changelog | ForEach-Object { $_.Trim() } | Where-Object { $_.Length -gt 0 })
    windows        = [ordered]@{
        version   = $winVersion
        fileName  = $exeFileName
        assetName = $exeFileName
        sha256    = $winSha
        sizeBytes = [int64]$winSize
        url       = "https://github.com/$Repo/releases/download/$Tag/$exeFileName"
        mirrors   = @()
    }
}

$manifestPath = Join-Path $OutDir "release-manifest.json"
$manifestJson = ($manifest | ConvertTo-Json -Depth 6) + "`n"
Write-Utf8NoBom -Path $manifestPath -Text $manifestJson

Write-Host "[Agent_Rules] Release bundle staged in: $OutDir" -ForegroundColor Green
Write-Host "  Tag      : $Tag"
Write-Host "  Windows  : V$winVersion ($winSize B) sha256=$winSha"
Write-Host "  Manifest : $manifestPath"

if (-not [string]::IsNullOrWhiteSpace($DeployLocalDir)) {
    New-Item -ItemType Directory -Path $DeployLocalDir -Force | Out-Null
    Copy-Item -Path $winDest -Destination (Join-Path $DeployLocalDir $exeFileName) -Force
    Write-Host "[Agent_Rules] Deployed local binary to: $DeployLocalDir" -ForegroundColor Cyan
}

if ($Publish) {
    $notes = if ($manifest.changelog.Count -gt 0) {
        ($manifest.changelog | ForEach-Object { "- $_" }) -join "`n"
    } else {
        "Agent Rules $Tag"
    }
    Write-Host "[Agent_Rules] Publishing GitHub Release $Tag..." -ForegroundColor Yellow
    & gh release create $Tag --repo $Repo --title "Agent Rules $Tag" --notes $notes $winDest $manifestPath
    if ($LASTEXITCODE -ne 0) {
        throw "gh release create failed with exit code $LASTEXITCODE"
    }
    Write-Host "[Agent_Rules] Published GitHub Release $Tag successfully." -ForegroundColor Green
}
