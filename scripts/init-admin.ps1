param(
    [string]$Name = "admin",
    [string]$Password = "",
    [string]$DisplayName = "系统管理员",
    [string]$Dir = ""
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($Dir)) {
    $scriptRoot = Split-Path -Parent $PSScriptRoot
    $Dir = Join-Path $scriptRoot "bin"
}
$Dir = (Resolve-Path -LiteralPath $Dir).Path
$exe = Join-Path $Dir "docnum-hub.exe"
if (-not (Test-Path -LiteralPath $exe)) {
    $exe = Join-Path $Dir "docnum-hub"
}
if (-not (Test-Path -LiteralPath $exe)) {
    Write-Error "未找到 docnum-hub 二进制（目录：$Dir）。请先执行 make build 或将 -Dir 指向二进制目录。"
    exit 2
}

$generated = $false
if ([string]::IsNullOrWhiteSpace($Password)) {
    $bytes = New-Object byte[] 12
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $Password = ([Convert]::ToBase64String($bytes) -replace '[^A-Za-z0-9]', '').Substring(0, 10) + "A1"
    $generated = $true
}

$env:DOCNUM_EXE_DIR = $Dir
& $exe init-admin --name $Name --password $Password --display-name $DisplayName
if ($LASTEXITCODE -ne 0) {
    Write-Error "init-admin 执行失败（退出码 $LASTEXITCODE）。若库中已有用户，请直接登录或走首次启动网页初始化。"
    exit $LASTEXITCODE
}
if ($generated) {
    Write-Host "随机生成的初始密码（仅显示一次，请妥善保存）：$Password" -ForegroundColor Yellow
}
Write-Host "初始化完成。启动二进制后访问登录页，使用账号 $Name 登录。"
