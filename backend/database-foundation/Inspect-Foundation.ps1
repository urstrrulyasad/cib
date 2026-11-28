[CmdletBinding()]
param([switch]$IncludePackage)

# File inspection only. Never starts Java, services, a SQL client, or a database connection.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$module = $PSScriptRoot
$resources = Join-Path $module 'src\main\resources'
$root = Split-Path -Parent (Split-Path -Parent $module)
$catalogPath = Join-Path $resources 'schema-catalog.csv'
$utf8 = New-Object System.Text.UTF8Encoding($false, $true)
$sourceFiles = @(Get-ChildItem -LiteralPath $module -Recurse -File | Where-Object {
  $_.FullName -notlike (Join-Path $module 'target\*')
})
foreach ($file in $sourceFiles) {
  $bytes = [IO.File]::ReadAllBytes($file.FullName)
  $text = $utf8.GetString($bytes)
  if ($text.Contains("`r") -or -not $text.EndsWith("`n") -or
      ($file.Extension -ne '.md' -and $text -match '(?m)[ \t]+$') -or
      ($bytes.Length -ge 3 -and $bytes[0] -eq 239 -and $bytes[1] -eq 187 -and $bytes[2] -eq 191)) {
    throw "UTF-8/LF/whitespace policy failed: $($file.FullName)"
  }
}
$catalogText = [IO.File]::ReadAllText($catalogPath, $utf8)
$lines = @($catalogText.TrimEnd("`r", "`n") -split '\r?\n')
if ($lines.Count -ne 17 -or $lines[0] -cne 'service,schema') { throw 'Catalog header/count mismatch.' }
$entries = @($catalogText | ConvertFrom-Csv)
$names = New-Object 'System.Collections.Generic.HashSet[string]'
$services = New-Object 'System.Collections.Generic.HashSet[string]'
$expected = @('schema-catalog.csv', 'logback.xml')
$inventory = @()
foreach ($entry in $entries) {
  if ($entry.service -cnotmatch '^[a-z]+(?:-[a-z]+)*-service$' -or
      $entry.schema -cnotmatch '^cib_[a-z_]{1,40}$' -or
      -not $names.Add($entry.schema) -or -not $services.Add($entry.service)) {
    throw 'Invalid or duplicate catalog entry.'
  }
  $relative = 'db/foundation/postgresql/{0}/V001__schema_foundation.sql' -f $entry.schema
  $expected += $relative
  $path = Join-Path $resources $relative
  $bytes = [IO.File]::ReadAllBytes($path)
  if ($bytes.Length -eq 0 -or $bytes.Length -gt 65536) { throw 'Invalid resource size.' }
  $text = $utf8.GetString($bytes)
  $sql = ([regex]::Replace($text, '(?m)^--[^\r\n]*', '')).Trim()
  $schema = [regex]::Escape($entry.schema)
  $service = [regex]::Escape($entry.service)
  $pattern = "\AREVOKE ALL ON SCHEMA $schema FROM PUBLIC;\s+COMMENT ON SCHEMA $schema IS 'CIB schema foundation: $service(?: including limits)?; no business model installed';\z"
  if ($sql -cnotmatch $pattern) { throw "Non-shell SQL in $path" }
  $inventory += [pscustomobject]@{
    Service = $entry.service
    Schema = $entry.schema
    Resource = $relative
    SHA256 = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
  }
}
$actual = @(Get-ChildItem -LiteralPath $resources -File -Recurse | ForEach-Object {
  $_.FullName.Substring($resources.Length + 1).Replace('\', '/')
})
if (@(Compare-Object ($expected | Sort-Object) ($actual | Sort-Object)).Count -ne 0) {
  throw 'Unexpected or missing runtime resource.'
}
$bootstrap = [IO.File]::ReadAllText((Join-Path $module 'bootstrap\local-new-database.sql'), $utf8)
$schemaArray = [regex]::Match($bootstrap, '(?s)schemas constant text\[\] := ARRAY\[(.*?)\];')
if (-not $schemaArray.Success) { throw 'Bootstrap schema array missing.' }
$bootstrapNames = @([regex]::Matches($schemaArray.Groups[1].Value, "'(cib_[a-z_]+)'") | ForEach-Object {
  $_.Groups[1].Value
})
if ($bootstrapNames.Count -ne 16 -or
    @(Compare-Object @($names | Sort-Object) @($bootstrapNames | Sort-Object)).Count -ne 0) {
  throw 'Bootstrap/catalog ownership mismatch.'
}
foreach ($file in @((Join-Path $module 'pom.xml'), (Join-Path $root 'backend\pom.xml'),
    (Join-Path $resources 'logback.xml'))) {
  [xml]$xml = [IO.File]::ReadAllText($file, $utf8)
  if ($null -eq $xml.DocumentElement) { throw 'Empty XML document.' }
}
[xml]$parent = [IO.File]::ReadAllText((Join-Path $root 'backend\pom.xml'), $utf8)
if (@($parent.project.modules.module | Where-Object { $_ -ceq 'database-foundation' }).Count -ne 1 -or
    $parent.project.parent.version -cne '4.1.3' -or $parent.project.properties.'java.version' -cne '25') {
  throw 'Reactor module or pinned toolchain mismatch.'
}
$packageInspected = $false
if ($IncludePackage) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $jar = Join-Path $module 'target\cib-database-foundation-0.1.0-SNAPSHOT.jar'
  $archive = [IO.Compression.ZipFile]::OpenRead($jar)
  try {
    foreach ($relative in $expected) {
      $zipped = $archive.GetEntry('BOOT-INF/classes/' + $relative)
      if ($null -eq $zipped) { throw "Packaged resource missing: $relative" }
      $stream = $zipped.Open()
      $sha = [Security.Cryptography.SHA256]::Create()
      try { $hash = ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '') }
      finally { $sha.Dispose(); $stream.Dispose() }
      if ($hash -cne (Get-FileHash -LiteralPath (Join-Path $resources $relative) -Algorithm SHA256).Hash) {
        throw "Packaged resource differs: $relative"
      }
    }
    $packagedSql = @($archive.Entries | Where-Object { $_.FullName -like 'BOOT-INF/classes/*.sql' })
    if ($packagedSql.Count -ne 16) { throw 'Unexpected SQL in executable JAR.' }
    if ($archive.Entries.FullName -match '(^|/)bootstrap/|BOOT-INF/lib/(opentelemetry|spring-web|tomcat)') {
      throw 'Bootstrap, telemetry or web runtime unexpectedly packaged.'
    }
    $manifest = $archive.GetEntry('META-INF/MANIFEST.MF')
    $reader = New-Object IO.StreamReader($manifest.Open())
    try { $manifestText = $reader.ReadToEnd() } finally { $reader.Dispose() }
    if ($manifestText -notmatch 'Start-Class: com\.cib\.database\.DatabaseFoundation') {
      throw 'Wrong executable entry point.'
    }
    $classes = @(Get-ChildItem -LiteralPath (Join-Path $module 'target\classes\com\cib\database') -Filter '*.class' -File)
    foreach ($class in $classes) {
      $zipped = $archive.GetEntry('BOOT-INF/classes/com/cib/database/' + $class.Name)
      if ($null -eq $zipped) { throw 'Compiled class missing from executable JAR.' }
      $stream = $zipped.Open()
      $sha = [Security.Cryptography.SHA256]::Create()
      try { $hash = ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '') }
      finally { $sha.Dispose(); $stream.Dispose() }
      if ($hash -cne (Get-FileHash -LiteralPath $class.FullName -Algorithm SHA256).Hash) {
        throw 'Packaged class differs from compiler output.'
      }
    }
    $packageInspected = $true
  } finally { $archive.Dispose() }
}
[pscustomobject]@{
  Kind = 'offline_file_inspection_only'
  CatalogEntries = $entries.Count
  ShellResources = $inventory.Count
  BootstrapMatchesCatalog = $true
  SourceFormattingChecked = $true
  PackageInspected = $packageInspected
  DatabaseConnections = $false
  SqlParsedByPostgreSQL = $false
  Resources = $inventory
} | ConvertTo-Json -Depth 5
