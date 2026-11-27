param(
    [string]$OutputPath = (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'output\native\beichen-approved-file.exe')
)

$ErrorActionPreference = 'Stop'
if (![Environment]::Is64BitOperatingSystem) {
    throw 'The file approval helper requires x64 Windows.'
}
$replaceCompiler = Join-Path ([Environment]::GetFolderPath('Windows')) 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1')
$replaceCompilerSignature = Get-AuthenticodeSignature -LiteralPath $replaceCompiler
if ($replaceCompilerSignature.Status -ne 'Valid' -or $replaceCompilerSignature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') {
    throw 'The Microsoft x64 compiler could not be verified.'
}
$replaceRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$replaceInterop = Join-Path $replaceRoot 'native\windows-sandbox\Win32.cs'
$replaceSource = Join-Path $PSScriptRoot 'ReplaceFile.cs'
$replaceOutput = [System.IO.Path]::GetFullPath($OutputPath)
[System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($replaceOutput)) | Out-Null
& $replaceCompiler /nologo /target:exe /platform:x64 /langversion:5 /checked+ /optimize+ /warnaserror+ "/out:$replaceOutput" $replaceInterop $replaceSource
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
Get-FileHash -LiteralPath $replaceOutput -Algorithm SHA256 | Select-Object Path, Hash
