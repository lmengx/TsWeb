param([Parameter(Mandatory)][string]$Version,[Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
if ($Version -cnotmatch '^\d+\.\d+\.\d+(-[a-zA-Z0-9_-]+)?$') {throw 'Invalid release'}
$project = Join-Path $PSScriptRoot 'bridge/Core/Dimensions.Core.csproj'
dotnet build $project -c Release --nologo -v:q "-p:InformationalVersion=$Version" -p:RestoreIgnoreFailedSources=true
if ($LASTEXITCODE -ne 0) {throw 'Core build failed'}
$destination = Join-Path $OutputDirectory "releases/$Version"
New-Item -ItemType Directory -Path $destination -Force | Out-Null
$core = Join-Path $destination 'Dimensions.Core.dll'
if (Test-Path -LiteralPath $core) {throw 'Release already exists'}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'bridge/Core/bin/Release/net9.0/Dimensions.Core.dll') -Destination $core
Set-Content -LiteralPath "$core.sha256" -Value (Get-FileHash -LiteralPath $core -Algorithm SHA256).Hash -Encoding ascii
$loader = Join-Path $OutputDirectory 'Dimensions.Loader.dll'
if (!(Test-Path -LiteralPath $loader)) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'bridge/Loader/bin/Release/net9.0/Dimensions.Loader.dll') -Destination $loader
}
