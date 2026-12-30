param(
    [string]$Url = "http://127.0.0.1:8080",
    [string]$User = "admin",
    [string]$Password = "",
    [string]$PurgeBatch = "0",
    [switch]$PurgeLatest,
    [switch]$PurgeAfterGenerate,
    [string]$Smoke = "",
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$ExtraArgs = @()
)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"
$scriptRoot = Split-Path -Parent $PSScriptRoot
$argsList = @((Join-Path $scriptRoot "scripts\seed-demo.mjs"), "--url", $Url, "--user", $User, "--password", $Password)
if ($PurgeBatch -ne "0") { $argsList += @("--purge-batch", $PurgeBatch) }
if ($PurgeLatest) { $argsList += "--purge-latest" }
if ($PurgeAfterGenerate) { $argsList += "--purge-after-generate" }
if ($Smoke -ne "") { $argsList += @("--smoke", $Smoke) }
if ($ExtraArgs.Count -gt 0) { $argsList += $ExtraArgs }
& node @argsList
exit $LASTEXITCODE
