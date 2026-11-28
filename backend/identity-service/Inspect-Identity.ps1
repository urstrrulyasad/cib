[CmdletBinding()]
param([switch]$IncludePackage)

# File inspection only: no Java execution, Spring context, network or database access.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$module = $PSScriptRoot
$backend = Split-Path -Parent $module
$utf8 = New-Object Text.UTF8Encoding($false, $true)
$files = @(Get-ChildItem -LiteralPath $module -File -Recurse | Where-Object {
  $_.FullName -notlike (Join-Path $module 'target\*')
})
foreach ($file in $files) {
  $bytes = [IO.File]::ReadAllBytes($file.FullName)
  $text = $utf8.GetString($bytes)
  if ($text.Contains("`r") -or -not $text.EndsWith("`n") -or
      ($file.Extension -ne '.md' -and $text -match '(?m)[ \t]+$') -or
      ($bytes.Length -ge 3 -and $bytes[0] -eq 239 -and $bytes[1] -eq 187 -and $bytes[2] -eq 191)) {
    throw "UTF-8/LF/whitespace policy failed: $($file.FullName)"
  }
}
$java = @(Get-ChildItem -LiteralPath (Join-Path $module 'src\main\java') -Filter '*.java' -File -Recurse)
if ($java.Count -ne 11) { throw 'Unexpected Java source inventory.' }
$forbidden = '(?m)\bstatic\s+void\s+main\s*\(|SpringApplication\.run|@(?:RestController|Controller|SpringBootApplication|PostConstruct|Scheduled|EnableWebSecurity|EnableJpaRepositories|Entity|Transactional)|\b(?:CommandLineRunner|ApplicationRunner|DriverManager|Flyway|SecurityFilterChain|WebSecurityConfigurerAdapter|RegisteredJwtAuthenticationConverter|JpaRepository|DataSource|JdbcTemplate)\b|jakarta\.persistence|java\.sql|\.csrf\(|\.permitAll\(|\.clean\(|\.repair\(|\.migrate\(|UUID\.randomUUID\(\)\.toByteArray\(|dummy-token-|admin123|\blombok\.|```'
foreach ($file in $java) {
  $text = [IO.File]::ReadAllText($file.FullName, $utf8)
  $relative = $file.FullName.Substring((Join-Path $module 'src\main\java').Length + 1)
  $package = (Split-Path -Parent $relative).Replace('\', '.')
  if ($text -cnotmatch ('(?m)^package ' + [regex]::Escape($package) + ';$')) {
    throw "Invalid Java package: $relative"
  }
  if ($text -match $forbidden) { throw "Forbidden identity source construct: $relative" }
}
if (Test-Path -LiteralPath (Join-Path $module 'src\test')) { throw 'Tests are outside this slice.' }
foreach ($path in @('target\test-classes', 'target\surefire-reports', 'target\failsafe-reports')) {
  if (Test-Path -LiteralPath (Join-Path $module $path)) { throw 'Unexpected test output.' }
}
$resources = @(Get-ChildItem -LiteralPath (Join-Path $module 'src\main\resources') -File -Recurse)
if ($resources.Count -ne 1 -or $resources[0].Name -cne 'identity-library.yml') {
  throw 'Unexpected identity resource; no application.yml, logback.xml or SQL allowed.'
}
$yaml = [IO.File]::ReadAllText($resources[0].FullName, $utf8)
if ($yaml -match '(?m)^server:|jdbc:|password:|jwk-set-uri:|issuer:|enabled:\s*true' -or
    $yaml -notmatch 'enabled: false' -or $yaml -notmatch 'mode: never') {
  throw 'Unsafe example resource.'
}
[xml]$parent = [IO.File]::ReadAllText((Join-Path $backend 'pom.xml'), $utf8)
[xml]$pom = [IO.File]::ReadAllText((Join-Path $module 'pom.xml'), $utf8)
if (@($parent.project.modules.module | Where-Object { $_ -ceq 'identity-service' }).Count -ne 1 -or
    $parent.project.parent.version -cne '4.1.3' -or $parent.project.properties.'java.version' -cne '25' -or
    $pom.project.parent.relativePath -cne '../pom.xml') { throw 'Reactor or pinned version mismatch.' }
$actualDependencies = @($pom.project.dependencies.dependency | ForEach-Object {
  if ($null -ne $_.SelectSingleNode('*[local-name()="version"]')) { throw 'Dependency version override.' }
  [string]$_.groupId + ':' + [string]$_.artifactId
})
$expectedDependencies = @('org.springframework:spring-context',
  'org.springframework.security:spring-security-crypto', 'com.fasterxml.jackson.core:jackson-annotations')
if (@(Compare-Object ($expectedDependencies | Sort-Object) ($actualDependencies | Sort-Object)).Count -ne 0) {
  throw 'Unexpected dependency set.'
}
$boot = $pom.project.build.plugins.plugin | Where-Object { $_.artifactId -ceq 'spring-boot-maven-plugin' }
if ($boot.configuration.skip -cne 'true') { throw 'Executable repackaging must be disabled.' }
$config = [IO.File]::ReadAllText((Join-Path $module 'src\main\java\com\cib\identity\config\IdentitySecurityConfig.java'), $utf8)
if ($config -notmatch '@Profile\("identity-components"\)' -or $config -notmatch '600_000' -or
    $config -notmatch 'PBKDF2WithHmacSHA256') { throw 'Opt-in or encoder configuration missing.' }
$service = [IO.File]::ReadAllText((Join-Path $module 'src\main\java\com\cib\identity\service\IdentityService.java'), $utf8)
foreach ($method in @('register', 'login', 'verifyMfa', 'generateToken')) {
  if ($service -notmatch ('(?s)public\s+\w+\s+' + $method + '\([^)]*\)\s*\{\s*throw disabled\(\);\s*\}')) {
    throw 'All authentication and provisioning operations must fail closed.'
  }
}
if ($service -notmatch 'public boolean isEnabled\(\)\s*\{\s*return false;\s*\}' -or
    $service -notmatch 'return new IllegalStateException\(' -or $service -match '\.encode\(|\.matches\(|\.save\(') {
  throw 'Identity service must remain disabled and without credential or persistence operations.'
}
foreach ($name in @('User', 'MfaCredential', 'Session')) {
  $model = [IO.File]::ReadAllText((Join-Path $module ('src\main\java\com\cib\identity\model\' + $name + '.java')), $utf8)
  if ($model -notmatch ('public record ' + $name + '\(UUID id,') -or $model -notmatch '@JsonIgnore' -or
      $model -notmatch ('return "' + $name + '\[redacted\]";')) {
    throw 'Internal metadata must use UUID identity and exclude sensitive values from diagnostics.'
  }
}
foreach ($consumer in @('channel-bff', 'libraries\platform-web')) {
  $consumerPath = Join-Path $backend $consumer
  $consumerFiles = @(Get-ChildItem -LiteralPath (Join-Path $consumerPath 'src') -File -Recurse)
  $consumerFiles += Get-Item -LiteralPath (Join-Path $consumerPath 'pom.xml')
  foreach ($file in $consumerFiles) {
    if ([IO.File]::ReadAllText($file.FullName, $utf8) -match 'com\.cib\.identity|cib-identity-service') {
      throw 'Identity must not be wired into the existing mock consumers.'
    }
  }
}
$packageInspected = $false
if ($IncludePackage) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $jar = Join-Path $module 'target\cib-identity-service-0.1.0-SNAPSHOT.jar'
  $archive = [IO.Compression.ZipFile]::OpenRead($jar)
  try {
    if ($archive.Entries.FullName -match '^BOOT-INF/|^org/springframework/boot/loader/|(?i)\.sql$') {
      throw 'Identity must be a plain library without SQL or a Boot launcher.'
    }
    $reader = New-Object IO.StreamReader($archive.GetEntry('META-INF/MANIFEST.MF').Open())
    try { $manifest = $reader.ReadToEnd() } finally { $reader.Dispose() }
    if ($manifest -match '(?m)^(Main-Class|Start-Class):') { throw 'Unexpected executable entry point.' }
    $classes = Join-Path $module 'target\classes'
    $outputs = @(Get-ChildItem -LiteralPath $classes -File -Recurse)
    if (@($outputs | Where-Object Extension -EQ '.class').Count -lt $java.Count) { throw 'Missing compiled classes.' }
    foreach ($output in $outputs) {
      $relative = $output.FullName.Substring($classes.Length + 1).Replace('\', '/')
      $entry = $archive.GetEntry($relative)
      if ($null -eq $entry) { throw "Missing packaged output: $relative" }
      $stream = $entry.Open()
      $sha = [Security.Cryptography.SHA256]::Create()
      try { $hash = ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '') }
      finally { $sha.Dispose(); $stream.Dispose() }
      if ($hash -cne (Get-FileHash -LiteralPath $output.FullName -Algorithm SHA256).Hash) {
        throw "Packaged output mismatch: $relative"
      }
    }
    $packageInspected = $true
  } finally { $archive.Dispose() }
}
[pscustomobject]@{
  Kind = 'offline_file_inspection_only'
  SourceFiles = $java.Count
  ModuleFiles = $files.Count
  PackageInspected = $packageInspected
  MockConsumersUnwired = $true
  RuntimeStarted = $false
  DatabaseConnections = $false
  TestsRun = $false
  CompilationProvenByThisInspection = $false
} | ConvertTo-Json -Depth 3
