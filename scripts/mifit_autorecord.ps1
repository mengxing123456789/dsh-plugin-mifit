# 小米运动健康「记录」自动点击（本机镜像通道的 1 Hz 序列要靠 App 侧点开始记录）
#
# 两种模式：
#   -Mode adb     通过 adb 给安卓虚拟机发 tap（需要 Androws 打开 adb 调试）
#   -Mode window  直接给 Androws 窗口投递鼠标消息（不需要 adb，但要知道点击坐标）
#
# 用法：
#   pwsh -File scripts/mifit_autorecord.ps1 -DryRun                 # 只看计划，不点
#   pwsh -File scripts/mifit_autorecord.ps1 -Once -Mode window      # 点一次
#   pwsh -File scripts/mifit_autorecord.ps1 -IntervalMinutes 60     # 每 60 分钟点一次
#
# 配置：scripts/autorecord.json（不存在则用参数/默认值）
#   { "window": "Androws", "tapX": 640, "tapY": 700, "adbSerial": "", "recordMinutes": 0 }
#
# 注意：脚本只做「点一下开始记录」，不读数据、不改 App 设置、不联网。

[CmdletBinding()]
param(
  [ValidateSet('adb', 'window')] [string] $Mode = 'adb',
  [int]    $IntervalMinutes = 60,
  [int]    $TapX = 0,
  [int]    $TapY = 0,
  [string] $WindowTitle = 'Androws',
  [string] $AdbSerial = '',
  [string] $Adb = 'adb',
  [string] $Config = '',
  [switch] $Once,
  [switch] $DryRun
)

$ErrorActionPreference = 'Stop'

# PS 5.1 的 param 默认值里 $PSScriptRoot 可能是空串，这里再补一次
if (-not $Config) { $Config = Join-Path $PSScriptRoot 'autorecord.json' }
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
if (-not $Config) { $Config = Join-Path $scriptDir 'autorecord.json' }

function Read-Cfg {
  param([string] $Path)
  if (-not (Test-Path $Path)) { return $null }
  try { return Get-Content $Path -Raw -Encoding UTF8 | ConvertFrom-Json } catch {
    Write-Warning "配置读不了（$Path）：$($_.Exception.Message)；改用参数"
    return $null
  }
}

$cfg = Read-Cfg -Path $Config
if ($cfg) {
  if ($cfg.window) { $WindowTitle = [string]$cfg.window }
  if ($cfg.tapX) { $TapX = [int]$cfg.tapX }
  if ($cfg.tapY) { $TapY = [int]$cfg.tapY }
  if ($cfg.adbSerial) { $AdbSerial = [string]$cfg.adbSerial }
}

if ($Mode -eq 'adb') {
  $adbCmd = Get-Command $Adb -ErrorAction SilentlyContinue
  if (-not $adbCmd) {
    Write-Error "找不到 adb（$Adb）。装 platform-tools 后重试，或改用 -Mode window。"
    exit 2
  }
  $sel = @()
  if ($AdbSerial) { $sel = @('-s', $AdbSerial) }
  $devices = & $Adb @sel devices 2>&1
  $ready = @($devices | Where-Object { $_ -match '\sdevice$' })
  if ($ready.Count -eq 0) {
    Write-Error "adb 没看到已授权的设备：`n$($devices -join "`n")`n在 Androws 里打开 USB/adb 调试，或改用 -Mode window。"
    exit 3
  }
  if ($DryRun) {
    Write-Host "[dry-run] 将要执行：$Adb $($sel -join ' ') shell input tap $TapX $TapY（每 $IntervalMinutes 分钟一次）"
    exit 0
  }
  $tick = {
    & $Adb @sel shell input tap $TapX $TapY 2>&1 | Out-Null
    Write-Host ("[{0}] adb tap {1},{2}" -f (Get-Date -Format 'HH:mm:ss'), $TapX, $TapY)
  }
}
else {
  # 投递鼠标消息，不抢焦点、不动真实光标
  if (-not ([System.Management.Automation.PSTypeName]'MifitClick').Type) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class MifitClick {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)]
  public static extern IntPtr FindWindow(string cls, string title);
  [DllImport("user32.dll")]
  public static extern IntPtr PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static bool TapAt(IntPtr hWnd, int x, int y) {
    if (hWnd == IntPtr.Zero) return false;
    IntPtr lp = (IntPtr)((y << 16) | (x & 0xFFFF));
    PostMessage(hWnd, 0x0200, IntPtr.Zero, lp);              // WM_MOUSEMOVE
    PostMessage(hWnd, 0x0201, (IntPtr)1, lp);                // WM_LBUTTONDOWN
    PostMessage(hWnd, 0x0202, IntPtr.Zero, lp);              // WM_LBUTTONUP
    return true;
  }
  public static IntPtr Find(string title) {
    IntPtr h = FindWindow(null, title);
    if (h != IntPtr.Zero) return h;
    foreach (System.Diagnostics.Process p in System.Diagnostics.Process.GetProcesses()) {
      if (!p.MainWindowHandle.Equals(IntPtr.Zero) && p.MainWindowTitle != null && p.MainWindowTitle.Contains(title)) return p.MainWindowHandle;
    }
    return IntPtr.Zero;
  }
}
'@
  }
  $hwnd = [MifitClick]::Find($WindowTitle)
  if ($hwnd -eq [IntPtr]::Zero) {
    Write-Error "没找到窗口「$WindowTitle」。先用 Get-Process | Where-Object MainWindowTitle 看看标题。"
    exit 4
  }
  $rect = New-Object MifitClick+RECT
  [void][MifitClick]::GetClientRect($hwnd, [ref]$rect)
  $w = $rect.Right - $rect.Left; $h = $rect.Bottom - $rect.Top
  Write-Host ("窗口「{0}」句柄={1} 客户区={2}x{3}" -f $WindowTitle, $hwnd, $w, $h)
  if ($TapX -le 0 -or $TapY -le 0) {
    # 没配坐标时用客户区右中偏下（多数 Androws 布局里「记录」悬浮按钮在右下）
    $TapX = [int]($w * 0.86); $TapY = [int]($h * 0.72)
    Write-Host "未指定坐标，用默认点 $TapX,$TapY（可用 -TapX/-TapY 或 autorecord.json 覆盖）"
  }
  if ($DryRun) {
    Write-Host "[dry-run] 将向 hwnd=$hwnd 投递 WM_LBUTTONDOWN/UP 于 ($TapX,$TapY)，每 $IntervalMinutes 分钟一次"
    exit 0
  }
  $tick = {
    [void][MifitClick]::TapAt($hwnd, $TapX, $TapY)
    Write-Host ("[{0}] window tap {1},{2} → hwnd {3}" -f (Get-Date -Format 'HH:mm:ss'), $TapX, $TapY, $hwnd)
  }
}

& $tick
if ($Once) { exit 0 }
Write-Host "每 $IntervalMinutes 分钟点一次；Ctrl+C 结束。"
while ($true) {
  Start-Sleep -Seconds ($IntervalMinutes * 60)
  & $tick
}
