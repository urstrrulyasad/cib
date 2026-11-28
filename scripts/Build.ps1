[CmdletBinding()]
param([switch]$InstallFrontendDependencies)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$localJdk = Join-Path $root '.local-tools\jdk-25.0.5.1+2'
if (-not $env:JAVA_HOME -and (Test-Path -LiteralPath $localJdk)) { $env:JAVA_HOME = $localJdk }
if (-not $env:JAVA_HOME) { throw 'Set JAVA_HOME to JDK 25 before building.' }
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
$nodeVersion = (& node --version).Trim().TrimStart('v')
if ($LASTEXITCODE -ne 0 -or [version]$nodeVersion -lt [version]'22.22.3' -or [version]$nodeVersion -ge [version]'23.0.0') {
    throw 'Node 22.22.3 or newer in the 22.x line is required.'
}
$npmVersion = (& npm.cmd --version).Trim()
if ($LASTEXITCODE -ne 0 -or [version]$npmVersion -lt [version]'10.0.0' -or [version]$npmVersion -ge [version]'11.0.0') {
    throw 'npm 10.x is required for the committed lockfile.'
}
# Clean removes only Maven build output. Existing tests are retained but not run in this implementation pass.
& mvn.cmd -B -ntp -f (Join-Path $root 'backend\pom.xml') -DskipTests clean package
if ($LASTEXITCODE -ne 0) { throw 'Backend build failed.' }
Push-Location (Join-Path $root 'frontend\corporate-banking-app')
try {
    if ($InstallFrontendDependencies) {
        & npm.cmd ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency installation failed.' }
    }
    & npm.cmd run format:check
    if ($LASTEXITCODE -ne 0) { throw 'Frontend formatting check failed.' }
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
} finally { Pop-Location }
Write-Output 'Backend packages and frontend production bundle built. No test cases were added or executed.'