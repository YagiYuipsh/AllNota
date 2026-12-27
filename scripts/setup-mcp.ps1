param(
    [switch]$WhatIf,
    [switch]$SkipSkill
)

$ErrorActionPreference = "Stop"

$AppRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$ServerScript = Join-Path $AppRoot "src\mcp-server.js"
if (-not (Test-Path $ServerScript)) {
    throw "未找到 MCP 服务脚本: $ServerScript"
}

$NodeCmd = Get-Command node -ErrorAction Stop
$NodePath = $NodeCmd.Source

$ConfigDir = Join-Path $HOME ".gemini\config"
$ConfigPath = Join-Path $ConfigDir "mcp_config.json"

$ConfigObj = [ordered]@{}
if (Test-Path $ConfigPath) {
    $Raw = Get-Content -Path $ConfigPath -Raw -Encoding UTF8
    if ($null -ne $Raw -and $Raw.Trim()) {
        $Parsed = $Raw | ConvertFrom-Json
        foreach ($prop in $Parsed.PSObject.Properties) {
            $ConfigObj[$prop.Name] = $prop.Value
        }
    }
}

$ServersObj = [ordered]@{}
if ($ConfigObj.Contains("mcpServers") -and $null -ne $ConfigObj["mcpServers"]) {
    foreach ($prop in $ConfigObj["mcpServers"].PSObject.Properties) {
        $ServersObj[$prop.Name] = $prop.Value
    }
}

$ServersObj["allnota"] = [ordered]@{
    command = $NodePath
    args    = @($ServerScript)
}
$ConfigObj["mcpServers"] = $ServersObj

$JsonOutput = ($ConfigObj | ConvertTo-Json -Depth 10) + "`n"

$SkillSetupScript = Join-Path $PSScriptRoot "setup-skill.ps1"

if ($WhatIf) {
    Write-Host "[WhatIf] 将写入: $ConfigPath"
    Write-Host $JsonOutput
    if (-not $SkipSkill -and (Test-Path $SkillSetupScript)) {
        & $SkillSetupScript -WhatIf
    }
    exit 0
}

if (-not (Test-Path $ConfigDir)) {
    New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null
}

# 使用无 BOM 的 UTF-8 写入，避免部分 JSON 解析器报错
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($ConfigPath, $JsonOutput, $Utf8NoBom)

Write-Host "[OK] 已将 allnota MCP 写入 $ConfigPath"
Write-Host "     command = $NodePath"
Write-Host "     script  = $ServerScript"

if (-not $SkipSkill -and (Test-Path $SkillSetupScript)) {
    Write-Host ""
    & $SkillSetupScript
}

Write-Host "提示：请重启或刷新 Antigravity MCP Servers 列表使其生效。"
