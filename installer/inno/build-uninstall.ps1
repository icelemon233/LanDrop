param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$ProductName,
    [Parameter(Mandatory)][string]$Version,
    [Parameter(Mandatory)][string]$SetupId,
    [Parameter(Mandatory)][string]$IconFile,
    [switch]$Qa
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($ProductName -notmatch '^[a-zA-Z0-9]+$' -or $SetupId -notmatch '^[A-Za-z0-9._-]+$' -or $Version -notmatch '^\d+\.\d+\.\d+$') {
    throw 'Unexpected maintenance identity.'
}
# ui/build.ps1 has already provisioned the pinned native compiler.
$zig = if ($env:CINNA_ZIG) { $env:CINNA_ZIG } else { Join-Path $PSScriptRoot '..\..\.deps\zig-x86_64-windows-0.15.2\zig.exe' }
$description = "$ProductName - 卸载程序"
$exe = Join-Path $OutputDirectory "$description.exe"
$utf8 = [Text.UTF8Encoding]::new($false)
$level = if ($Qa) { 'asInvoker' } else { 'requireAdministrator' }
$config = @"
$(if ($Qa) { '#define CINNA_QA' })
static const wchar_t uninstallKey[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\$($SetupId)_is1";
static const wchar_t entryName[] = L"$description.exe";
"@
[IO.File]::WriteAllText((Join-Path $OutputDirectory 'UninstallConfig.h'), $config, $utf8)
$manifest = Join-Path $OutputDirectory 'uninstall.manifest'
[IO.File]::WriteAllText($manifest, @"
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security><requestedPrivileges><requestedExecutionLevel level="$level" uiAccess="false"/></requestedPrivileges></security>
  </trustInfo>
</assembly>
"@, $utf8)
$rc = Join-Path $OutputDirectory 'uninstall.rc'
$res = Join-Path $OutputDirectory 'uninstall.res'
[IO.File]::WriteAllText($rc, @"
1 24 "$($manifest.Replace('\','/'))"
1 ICON "$($IconFile.Replace('\','/'))"
1 VERSIONINFO
FILEVERSION $($Version.Replace('.',',')),0
PRODUCTVERSION $($Version.Replace('.',',')),0
FILEOS 0x40004
FILETYPE 1
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904B0"
    BEGIN
      VALUE "FileDescription", "$description\0"
      VALUE "OriginalFilename", "$description.exe\0"
      VALUE "CompanyName", "Cinna\0"
      VALUE "ProductName", "$ProductName\0"
      VALUE "FileVersion", "$Version.0\0"
      VALUE "ProductVersion", "$Version.0\0"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
"@, $utf8)
& $zig rc /c 65001 $rc $res
if ($LASTEXITCODE -ne 0) { throw 'Uninstall resource build failed.' }
& $zig c++ -target x86_64-windows-gnu -std=c++17 -Os -s -municode '-Wl,--subsystem,windows' -I $OutputDirectory (Join-Path $PSScriptRoot 'UninstallEntry.cpp') $res -o $exe -luser32 -ladvapi32 -lcrypt32
if ($LASTEXITCODE -ne 0) { throw 'Uninstall entry build failed.' }
$info = (Get-Item -LiteralPath $exe).VersionInfo
$pe = [IO.File]::ReadAllBytes($exe)
if ([BitConverter]::ToUInt16($pe, [BitConverter]::ToInt32($pe, 60) + 92) -ne 2 -or
    -not [Text.Encoding]::UTF8.GetString($pe).Contains(('requestedExecutionLevel level="' + $level + '"'))) {
    throw 'Uninstall entry must use the expected privilege level and Windows GUI subsystem.'
}
if ($info.FileDescription -cne $description -or $info.OriginalFilename -cne "$description.exe" -or $info.ProductName -cne $ProductName) {
    throw 'Uninstall entry has the wrong product or action.'
}
