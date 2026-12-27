param(
    [switch]$WhatIf,
    [switch]$All,
    [ValidateSet("antigravity", "claude", "codex", "agents")]
    [string[]]$Targets
)

$ErrorActionPreference = "Stop"

$AppRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$SourceSkill = Join-Path $AppRoot "skills\allnota\SKILL.md"
if (-not (Test-Path $SourceSkill)) {
    throw "未找到 AllNota Skill 源文件: $SourceSkill"
}

$Catalog = [ordered]@{
    antigravity = [ordered]@{
        Label      = "Antigravity"
        DetectDir  = Join-Path $HOME ".gemini"
        TargetFile = Join-Path $HOME ".gemini\config\skills\allnota\SKILL.md"
        AlwaysAuto = $true
    }
    claude = [ordered]@{
        Label      = "Claude Code"
        DetectDir  = Join-Path $HOME ".claude"
        TargetFile = Join-Path $HOME ".claude\skills\allnota\SKILL.md"
        AlwaysAuto = $false
    }
    codex = [ordered]@{
        Label      = "Codex"
        DetectDir  = Join-Path $HOME ".codex"
        TargetFile = Join-Path $HOME ".codex\skills\allnota\SKILL.md"
        AlwaysAuto = $false
    }
    agents = [ordered]@{
        Label      = "Standard Agents (.agents)"
        DetectDir  = Join-Path $HOME ".agents"
        TargetFile = Join-Path $HOME ".agents\skills\allnota\SKILL.md"
        AlwaysAuto = $false
    }
}

$SelectedKeys = @()
if ($Targets -and $Targets.Count -gt 0) {
    $SelectedKeys = $Targets | Select-Object -Unique
} elseif ($All) {
    $SelectedKeys = @($Catalog.Keys)
} else {
    foreach ($key in $Catalog.Keys) {
        $entry = $Catalog[$key]
        if ($entry.AlwaysAuto -or (Test-Path $entry.DetectDir)) {
            $SelectedKeys += $key
        }
    }
}

$SourceContent = [System.IO.File]::ReadAllText($SourceSkill, [System.Text.Encoding]::UTF8)
$SourceNormalized = $SourceContent -replace "`r`n", "`n"
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

Write-Host "AllNota Skill 源文件: $SourceSkill"

foreach ($key in $SelectedKeys) {
    $entry = $Catalog[$key]
    $targetFile = $entry.TargetFile
    $targetDir = Split-Path -Parent $targetFile
    $isUpToDate = $false

    if (Test-Path $targetFile) {
        $existing = [System.IO.File]::ReadAllText($targetFile, [System.Text.Encoding]::UTF8)
        if (($existing -replace "`r`n", "`n") -eq $SourceNormalized) {
            $isUpToDate = $true
        }
    }

    if ($WhatIf) {
        $state = if ($isUpToDate) { "已是最新" } else { "将写入/更新" }
        Write-Host "[WhatIf] $($entry.Label): $targetFile ($state)"
        continue
    }

    if (-not (Test-Path $targetDir)) {
        New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
    }

    if ($isUpToDate) {
        Write-Host "[OK] $($entry.Label) Skill 已是最新: $targetFile"
    } else {
        [System.IO.File]::WriteAllText($targetFile, $SourceContent, $Utf8NoBom)
        Write-Host "[OK] 已同步 $($entry.Label) Skill -> $targetFile"
    }
}

Write-Host "提示：其他未列出但支持标准 SKILL.md 的 Agent 可直接引用 $SourceSkill。"
