#Requires -Version 7.0
# Package the installer and verify its embedded assets against the reviewed release.
$ErrorActionPreference = 'Stop'
$plugin = (Resolve-Path -LiteralPath "$PSScriptRoot/..").Path
$root = (Resolve-Path -LiteralPath "$plugin/../../output/tsweb-installer").Path
$project = Join-Path $plugin 'TSWebInstaller.csproj'
$version = ([xml](Get-Content -LiteralPath $project -Raw)).Project.PropertyGroup.Version
dotnet build $project -c Release --nologo
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
$dll = Join-Path $plugin 'bin/Release/net9.0/TSWebInstaller.dll'
$assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($dll))
if ($assembly.GetName().Version.ToString(3) -ne $version) { throw 'DLL version mismatch' }

$assets = @{
  'engines.json' = 'engines/manifest.json'
  'common.tgz' = 'engines/common.tgz'
  'runtime.tgz' = 'payload/tsweb-runtime.tgz'
  'manifest.json' = 'payload/manifest.json'
}
foreach ($entry in $assets.GetEnumerator()) {
    $stream = $assembly.GetManifestResourceStream("TSWebInstaller.$($entry.Key)")
    try {
        $digest = (Get-FileHash -InputStream $stream).Hash
        if ($digest -ne (Get-FileHash -LiteralPath (Join-Path $root $entry.Value)).Hash) { throw "Asset mismatch: $($entry.Key)" }
    } finally { $stream.Dispose() }
}
$manifest = Get-Content -Raw -LiteralPath "$root/engines/manifest.json" | ConvertFrom-Json
foreach ($package in $manifest.packages) {
    $archive = Get-Item -LiteralPath (Join-Path "$root/engines" $package.file)
    if ($archive.Length -ne $package.size -or (Get-FileHash -LiteralPath $archive.FullName).Hash -ne $package.sha256) {
        throw "Unexpected runtime: $($package.rid)"
    }
}
$release = Join-Path $root $version
[void][IO.Directory]::CreateDirectory($release)
$files = [ordered]@{
    'TSWebInstaller.dll' = $dll
    'README.md' = "$plugin/README.md"
    'runtime-manifest.json' = "$root/payload/manifest.json"
    'engines.json' = "$root/engines/manifest.json"
}
$checks = foreach ($entry in $files.GetEnumerator()) {
    Copy-Item -LiteralPath $entry.Value -Destination (Join-Path $release $entry.Key)
    (Get-FileHash -LiteralPath $entry.Value).Hash.ToLowerInvariant() + '  ' + $entry.Key
}
Set-Content -LiteralPath "$release/SHA256SUMS.txt" -Encoding utf8 -Value $checks
$zip = Join-Path $root "TSWebInstaller-$version.zip"
$items = @($files.Keys) + @('SHA256SUMS.txt') | ForEach-Object { Join-Path $release $_ }
Compress-Archive -LiteralPath $items -DestinationPath $zip -CompressionLevel Optimal -Force
Get-FileHash -LiteralPath $zip, $dll | Select-Object Hash,Path
