# 一条命令装齐 dsh-plugin-mifit
#
#   .\install.ps1                                   # 装到默认 profile
#   .\install.ps1 --workspace "<workspace>" --port 8788 --python "python"
#   .\install.ps1 --copy                            # 复制模式（默认是 junction 链接）
#   .\install.ps1 --profile web                     # 指定 profile；--profile all 全装
#   .\install.ps1 --uninstall                       # 撤销
#
# 需要 Node ≥ 20；Python ≥ 3.9（没有也能装，只是服务拉不起来）。

[CmdletBinding()]
param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]] $Rest
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$entry = Join-Path $here 'install.mjs'

if (-not (Test-Path $entry)) {
    Write-Error "找不到 install.mjs（应该在 $here 旁边）"
    exit 2
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error '没有 Node.js。装 Node ≥ 20 后重试：https://nodejs.org/'
    exit 2
}

& node $entry @Rest
exit $LASTEXITCODE
