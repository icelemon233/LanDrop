param([Parameter(Mandatory)][string]$PayloadDirectory,[Parameter(Mandatory)][string]$Version,[string]$CompilerPath=$env:INNOSETUP_ISCC)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$uiProject=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$uiProduct=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'product.json') -Raw | ConvertFrom-Json
$uiParent=switch($uiProduct.Kind){'fan'{'work'} 'landrop'{'.local'} 'network'{'.runtime'}}
$uiRoot=Join-Path $uiProject ($uiParent+'\inno-qa-'+[Guid]::NewGuid().ToString('N'))
$uiSetup=Join-Path $uiRoot 'custom-ui-qa.exe'
& (Join-Path $PSScriptRoot 'build.ps1') -PayloadDirectory $PayloadDirectory -Version $Version -OutputFile $uiSetup -CompilerPath $CompilerPath -QaRoot $uiRoot -QaTheme dark | Write-Host
& (Join-Path $PSScriptRoot 'ui\test.ps1') | Write-Host
$uiRecord=Get-Content -LiteralPath (Join-Path $uiRoot 'records\installer.build.json') -Raw | ConvertFrom-Json
if($uiRecord.qaRoot -ne $uiRoot){throw 'Custom UI QA requires isolated registration and paths.'}
$uiApp=Join-Path $uiRoot '程序 安装 🧊'
$uiData=Join-Path $uiRoot 'data'
New-Item -ItemType Directory -Force -Path $uiApp,$uiData | Out-Null
$uiUserFile=Join-Path $uiApp '用户资料.txt';$uiDataFile=Join-Path $uiData '设置.txt'
[IO.File]::WriteAllText($uiUserFile,'keep custom UI installation files');[IO.File]::WriteAllText($uiDataFile,'keep custom UI application data')
$uiArgs=@('/CURRENTUSER','/NORESTART','/CINNAQAENTRY','/CINNAAUTO','/CINNAQAEXIT',('/DIR="'+$uiApp+'"'),'/TASKS=desktopicon,startmenuicon')
function Invoke-UiQa([string]$Label,[string[]]$Extra=@(),[bool]$ExpectedSuccess=$true){
  $uiLog=Join-Path $uiRoot ($Label+'.log')
  $uiProcess=Start-Process -FilePath $uiSetup -ArgumentList ($uiArgs+$Extra+@('/LOG="'+$uiLog+'"')) -WindowStyle Hidden -PassThru
  if(-not $uiProcess.WaitForExit(120000)){throw "Native UI QA timed out: $uiLog"}
  if($ExpectedSuccess -and $uiProcess.ExitCode -ne 0){throw "Native UI QA failed: $uiLog"}
  if(-not $ExpectedSuccess -and $uiProcess.ExitCode -eq 0){throw "Native UI QA should have cancelled: $uiLog"}
  if(-not ([IO.File]::ReadAllText($uiLog).Contains('Custom native installer UI initialized.'))){throw 'The real native presentation did not initialize.'}
  if([IO.File]::ReadAllText($uiUserFile) -ne 'keep custom UI installation files' -or [IO.File]::ReadAllText($uiDataFile) -ne 'keep custom UI application data'){throw 'Custom UI QA changed user data.'}
}
function Read-UiHashes {
  $uiHashes=@{}
  foreach($uiFile in (Get-ChildItem -LiteralPath $uiApp -File -Recurse)){
    $uiHashes[[IO.Path]::GetRelativePath($uiApp,$uiFile.FullName)]=(Get-FileHash -LiteralPath $uiFile.FullName -Algorithm SHA256).Hash
  }
  return $uiHashes
}
Invoke-UiQa 'fresh-handoff' @('/CINNAQAHANDOFF')
if(-not (Test-Path -LiteralPath (Join-Path $uiRoot ('shortcuts\desktop\'+$uiProduct.Name+'.lnk'))) -or -not (Test-Path -LiteralPath (Join-Path $uiRoot ('shortcuts\start\'+$uiProduct.Name+'\'+$uiProduct.Name+'.lnk')))){throw 'Native handoff lost selected shortcut options.'}
$uiPreviousExecutable=Join-Path $uiApp $uiProduct.Executable
$uiPreviousStream=[IO.File]::Open($uiPreviousExecutable,[IO.FileMode]::Append,[IO.FileAccess]::Write)
try{$uiPreviousBytes=[Text.Encoding]::ASCII.GetBytes('CINNA-QA-PREVIOUS-VERSION');$uiPreviousStream.Write($uiPreviousBytes,0,$uiPreviousBytes.Length)}finally{$uiPreviousStream.Dispose()}
$uiBefore=Read-UiHashes
Invoke-UiQa 'cancel-upgrade' @('/CINNAQACANCEL=40') $false
if(-not ([IO.File]::ReadAllText((Join-Path $uiRoot 'cancel-upgrade.log')).Contains('Foreground cancellation request sent to backend'))){throw 'Upgrade cancellation did not cross the foreground/backend transport.'}
$uiAfter=Read-UiHashes
foreach($uiPath in $uiBefore.Keys){if($uiAfter[$uiPath] -ne $uiBefore[$uiPath]){throw "Cancelled upgrade did not restore: $uiPath"}}
$uiKey=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Uninstall\'+$uiRecord.setupId+'_is1')
if(-not $uiKey){throw 'Cancelled upgrade lost the previous uninstall record.'};$uiKey.Dispose()
Invoke-UiQa 'upgrade'
$originalLine = Select-String -LiteralPath (Join-Path $uiRoot 'backend.log') -Pattern 'Original Setup EXE: (.*)$' | Select-Object -Last 1
if(-not $originalLine){throw 'The installer did not record its handoff.'}
$setupEntry = $originalLine.Matches[0].Groups[1].Value
if([IO.Path]::GetFileName($setupEntry) -cne ($uiProduct.Name+' - 安装程序.exe') -or (Test-Path -LiteralPath $setupEntry)){throw 'The named setup entry was not used or was left behind.'}
$uiUninstall=Join-Path $uiApp ($uiProduct.Name+' - 卸载程序.exe')
$entryKey='Software\Microsoft\Windows\CurrentVersion\Uninstall\'+$uiRecord.setupId+'_is1'
$registration=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($entryKey)
try {
  if($registration.GetValue('UninstallString') -cne ('"'+$uiUninstall+'"') -or $registration.GetValue('QuietUninstallString') -cne ('"'+$uiUninstall+'" /SILENT')){throw 'The registered uninstall command is incorrect.'}
  $engine=Join-Path $uiApp $registration.GetValue('CinnaUninstallEngine')
  if((Get-FileHash -LiteralPath $engine).Hash -ne $registration.GetValue('CinnaUninstallSHA256') -or (Get-FileHash -LiteralPath $uiUninstall).Hash -ne $uiRecord.machineUninstallEntry.sha256){throw 'Uninstall program identity mismatch.'}
} finally { $registration.Dispose() }
$uninstallShortcut=Join-Path $uiRoot ('shortcuts\start\'+$uiProduct.Name+'\卸载 '+$uiProduct.Name+'.lnk')
# WScript.Shell.TargetPath is code-page dependent on non-Chinese Windows.
# Read the installed .lnk using the Unicode Shell link interface instead.
if(-not (Test-Path -LiteralPath $uninstallShortcut -PathType Leaf)){
  throw "Missing uninstall shortcut: $uninstallShortcut"
}
$uiShortcutShell=$null
$uiShortcutFolder=$null
$uiShortcutItem=$null
$uiShortcutLink=$null
try {
  $uiShortcutShell=New-Object -ComObject Shell.Application
  $uiShortcutFolder=$uiShortcutShell.NameSpace((Split-Path -Parent $uninstallShortcut))
  if($null -eq $uiShortcutFolder){throw "Cannot open shortcut folder: $uninstallShortcut"}
  $uiShortcutItem=$uiShortcutFolder.ParseName([IO.Path]::GetFileName($uninstallShortcut))
  if($null -eq $uiShortcutItem -or -not $uiShortcutItem.IsLink){throw "Invalid shortcut: $uninstallShortcut"}
  $uiShortcutLink=$uiShortcutItem.GetLink
  $uiShortcutTarget=[string]$uiShortcutLink.Path
  if(-not [string]::Equals($uiShortcutTarget,$uiUninstall,[StringComparison]::OrdinalIgnoreCase)){
    throw "Uninstall shortcut target mismatch. Expected '$uiUninstall', got '$uiShortcutTarget'."
  }
} finally {
  foreach($obj in @($uiShortcutLink,$uiShortcutItem,$uiShortcutFolder,$uiShortcutShell)){
    if($null -ne $obj){[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($obj)}
  }
}
$badArgs=Start-Process -FilePath $uiUninstall -ArgumentList '/UNEXPECTED' -WindowStyle Hidden -Wait -PassThru
if($badArgs.ExitCode -eq 0 -or -not (Test-Path -LiteralPath $engine)){throw 'Uninstall entry accepted an invalid argument.'}
$uiUninstaller=Start-Process -FilePath $uiUninstall -ArgumentList '/SILENT' -WindowStyle Hidden -PassThru
if(-not $uiUninstaller.WaitForExit(90000) -or $uiUninstaller.ExitCode -ne 0){throw 'QA uninstall failed.'}
for($uiWait=0;$uiWait -lt 100;$uiWait++){
  $uiMutex=$null
  if(-not [Threading.Mutex]::TryOpenExisting(('Local\Cinna.InstallerQA.'+([IO.Path]::GetFileName($uiRoot).Substring(8))+'.Installing'),[ref]$uiMutex)){break}
  $uiMutex.Dispose();Start-Sleep -Milliseconds 100
}
# The entry hands off to Inno and exits so that it can be removed.
for($i=0;$i -lt 900;$i++){
  if(-not (Test-Path -LiteralPath $engine) -and -not (Test-Path -LiteralPath $uiUninstall) -and -not (Test-Path -LiteralPath ('HKCU:\'+$entryKey))){break}
  Start-Sleep -Milliseconds 100
}
if($i -eq 900 -or (Test-Path -LiteralPath $uiPreviousExecutable)){throw 'Named uninstall did not finish cleanup.'}
Write-Output ('PASS '+$uiProduct.Name+' named setup and uninstall, private registration and verified Inno handoff')
Invoke-UiQa 'cancel-fresh' @('/CINNAQACANCEL=40') $false
if(-not ([IO.File]::ReadAllText((Join-Path $uiRoot 'cancel-fresh.log')).Contains('Foreground cancellation request sent to backend'))){throw 'Fresh cancellation did not cross the foreground/backend transport.'}
if(Test-Path -LiteralPath (Join-Path $uiApp $uiProduct.Executable)){throw 'Cancelled fresh install left program files.'}
if(Get-ChildItem -LiteralPath $uiRoot -Directory -Filter ('.'+$uiProduct.Name+'.rollback-*')){throw 'Completed recovery left an upgrade journal.'}
[ordered]@{product=$uiProduct.Name;qaRoot=$uiRoot;checks=@('real native UI initializes and drives Inno','fresh and in-place upgrade','cancelled upgrade restores every original file hash and uninstall record','cancelled fresh install removes program changes','user files and application data preserved')} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $uiRoot 'custom-ui-results.json') -Encoding utf8NoBOM
Write-Output ('PASS '+$uiProduct.Name+' custom native UI, upgrade cancellation recovery and fresh cancellation: '+$uiRoot)
