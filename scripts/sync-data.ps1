param(
    [ValidateSet("status", "pull", "push")]
    [string]$Mode = "status"
)

$ErrorActionPreference = "Stop"

$AppRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path

Write-Host "[INFO] 自 DEV-003 起，AllNota 个人工作台数据 (data/) 已与 Git 解耦，不再通过 Git 提交或推送。"
Write-Host "[INFO] 请在工作台右上角「⚙ 设置」中将 dataDir 指向 Google Drive 同步文件夹（如 G:\我的云端硬盘\AllNota-Data）以实现双机无感同步。"

if ($Mode -eq "pull") {
    Write-Host "=== 拉取 AllNota 代码更新 (git pull --ff-only) ==="
    & git -C $AppRoot pull --ff-only
    if ($LASTEXITCODE -ne 0) {
        throw "git pull --ff-only 执行失败（退出码 $LASTEXITCODE）"
    }
    Write-Host "[OK] AllNota 代码拉取完成。"
}
