[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('platform-capability-service', 'channel-bff', 'mock-banking-service')]
    [string]$Service,
    [switch]$Mock
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$localJdk = Join-Path $root '.local-tools\jdk-25.0.5.1+2'
if (-not $env:JAVA_HOME -and (Test-Path -LiteralPath $localJdk)) { $env:JAVA_HOME = $localJdk }
if (-not $env:JAVA_HOME) { throw 'Set JAVA_HOME to JDK 25.' }
$java = Join-Path $env:JAVA_HOME 'bin\java.exe'
$jar = Join-Path $root "backend\$Service\target\cib-$Service-0.1.0-SNAPSHOT.jar"
if (-not (Test-Path -LiteralPath $jar)) { throw "Build first: $jar" }
$activeProfiles = @(([string]$env:SPRING_PROFILES_ACTIVE).Split(',') | ForEach-Object { $_.Trim() })
$mockRequested = $Mock -or ($activeProfiles -contains 'mock')
if ($mockRequested -and ($activeProfiles -contains 'production')) {
    throw 'Do not override a production profile with the local mock profile.'
}
if ($Service -eq 'mock-banking-service' -and -not $mockRequested) {
    throw 'The simulator requires -Mock or SPRING_PROFILES_ACTIVE=mock.'
}
if ($Service -eq 'platform-capability-service' -and -not $mockRequested) {
    $secretsDirectory = $env:CIB_SECRETS_DIRECTORY
    if (-not $secretsDirectory) { $secretsDirectory = Join-Path $root '.secrets' }
    if (-not [IO.Path]::IsPathRooted($secretsDirectory)) {
        $secretsDirectory = Join-Path $root $secretsDirectory
    }
    foreach ($name in @('CIB_JDBC_URL', 'CIB_DB_USER', 'CIB_DB_PASSWORD')) {
        $file = Join-Path $secretsDirectory $name
        $hasFile = (Test-Path -LiteralPath $file -PathType Leaf) -and (Get-Item -LiteralPath $file).Length -gt 0
        if (-not [Environment]::GetEnvironmentVariable($name) -and -not $hasFile) {
            throw "Supply $name through the environment or config-tree file for a dedicated NEW database, never legacy."
        }
    }
}
$arguments = @('-jar', $jar, '--server.address=127.0.0.1')
if ($Mock) { $arguments += '--spring.profiles.active=mock' }
# Foreground execution: Ctrl+C shuts down this service, no orphaned background process.
Push-Location $root
try {
    & $java @arguments
    if ($LASTEXITCODE -ne 0) { throw "$Service exited with code $LASTEXITCODE" }
} finally { Pop-Location }