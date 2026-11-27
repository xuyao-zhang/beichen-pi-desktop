param(
    [string]$OutputPath = (Join-Path (Split-Path -Parent $PSScriptRoot) 'output\native\beichen-windows-sandbox.exe')
)

$ErrorActionPreference = 'Stop'
if (![Environment]::Is64BitOperatingSystem) {
    throw 'The native sandbox helper requires 64-bit Windows.'
}

$source = Join-Path (Split-Path -Parent $PSScriptRoot) 'native\windows-sandbox'
$compiler = Join-Path ([Environment]::GetFolderPath('Windows')) 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'The Windows .NET Framework x64 compiler was not found.'
}
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1')
$signature = Get-AuthenticodeSignature -LiteralPath $compiler
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') {
    throw 'The Windows .NET Framework compiler did not verify.'
}

$absoluteOutput = [System.IO.Path]::GetFullPath($OutputPath)
[System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($absoluteOutput)) | Out-Null
$files = @(Get-ChildItem -LiteralPath $source -Filter '*.cs' -File | Sort-Object Name | ForEach-Object FullName)
& $compiler /nologo /target:exe /platform:x64 /langversion:5 /checked+ /optimize+ /warnaserror+ "/out:$absoluteOutput" /reference:System.Web.Extensions.dll @files
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
Get-FileHash -LiteralPath $absoluteOutput -Algorithm SHA256 | Select-Object Path, Hash
