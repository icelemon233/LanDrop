param([Parameter(Mandatory)][string]$ContextFile,[switch]$PackageOnly)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'cinna-windows.ps1')
$context=Get-Content -LiteralPath $ContextFile -Raw | ConvertFrom-Json -AsHashtable
$root=[IO.Path]::GetFullPath($context.root)
if(-not (Test-CinnaWithin (Join-Path $root '.packaging\staging') $ContextFile)){throw 'Candidate must be in this project staging directory.'}
$gate=[Threading.Mutex]::new($false,('Local\Cinna.Delivery.'+$context.product))
$locked=$false
$dataDirectory=$null
try{
  try{$locked=$gate.WaitOne(0)}catch [Threading.AbandonedMutexException]{$locked=$true}
  if(-not $locked){throw 'Another delivery is already using this product.'}
  $verified=& node (Join-Path $PSScriptRoot 'cinna-delivery.mjs') verify --context $ContextFile --root $root | ConvertFrom-Json
  if($LASTEXITCODE -ne 0){throw 'Candidate/source validation failed.'}
  & (Join-Path $PSScriptRoot 'verify-delivery.ps1') -ContextFile $ContextFile
  $installation=Get-CinnaInstallation $root
  $result=@{schema=1;product=$context.product;version=$context.version;installerSha256=$verified.installerSha256;status='not-installed';reason='first-installation-requires-user';completedAt=$null}
  if($PackageOnly -or $env:CI){$result.status=if($installation){'package-only'}else{'not-installed'};$result.reason='package-only-request'}
  elseif($installation){
    $manifest=Get-Content -LiteralPath $context.buildRecord -Raw | ConvertFrom-Json
    $baseline=$null
    foreach($parent in @('baselines','records','rollback')){
      $directory=Join-Path $root ('.packaging\'+$parent)
      if(-not (Test-Path -LiteralPath $directory)){continue}
      foreach($folder in @(Get-ChildItem -LiteralPath $directory -Directory)){
        $receiptFile=Join-Path $folder.FullName 'receipt.json'
        if(-not (Test-Path -LiteralPath $receiptFile)){continue}
        $receipt=Get-Content -LiteralPath $receiptFile -Raw | ConvertFrom-Json
        if($receipt.product -ne $installation.product -or $receipt.version -ne $installation.version){continue}
        $check=& node (Join-Path $PSScriptRoot 'cinna-delivery.mjs') check-bundle --root $root --directory $folder.FullName | ConvertFrom-Json
        if($LASTEXITCODE -ne 0){throw 'A possible installed baseline has damaged recovery resources.'}
        $oldManifest=Get-Content -LiteralPath (Join-Path $folder.FullName 'installer.build.json') -Raw | ConvertFrom-Json
        if(Test-CinnaInstalledPayload $installation.directory $oldManifest){$baseline=$folder.FullName;break}
      }
      if($baseline){break}
    }
    $pendingFile=Join-Path $root '.packaging\pending-upgrade.json'
    $alreadyInstalled=Test-CinnaInstalledPayload $installation.directory $manifest
    if($alreadyInstalled -and (Test-Path -LiteralPath $pendingFile)){
      $pending=Get-Content -LiteralPath $pendingFile -Raw | ConvertFrom-Json -AsHashtable
      if($pending.installerSha256 -ne $verified.installerSha256 -or $pending.contextFile -ne [IO.Path]::GetFullPath($ContextFile)){throw 'A different pending delivery needs recovery first.'}
      $baseline=$pending.rollbackBundle;$priorState=$pending.priorState
      $null=& node (Join-Path $PSScriptRoot 'cinna-delivery.mjs') check-bundle --root $root --directory $baseline
      if($LASTEXITCODE -ne 0){throw 'Pending recovery resources are invalid.'}
    }else{
      if([version]$context.version -le [version]$installation.version){throw ('Automatic upgrade refuses a non-increasing version: '+$installation.version+' -> '+$context.version)}
      if(-not $baseline){throw ('No complete, source-bound recovery bundle matches '+$installation.product+' '+$installation.version+'. Preserve the installed application and prepare the baseline first.')}
      & (Join-Path $PSScriptRoot 'verify-rollback.ps1') -ContextFile $ContextFile -BaselineDirectory $baseline -OldInstallationDirectory $installation.directory
      $dataDirectory=Get-CinnaDataDirectory $root
      $priorState=Wait-CinnaIdleAndExit $installation $dataDirectory
      Write-CinnaJson $pendingFile @{contextFile=[IO.Path]::GetFullPath($ContextFile);installerSha256=$verified.installerSha256;installation=$installation;rollbackBundle=$baseline;priorState=$priorState;phase='prepared';createdAt=[DateTimeOffset]::UtcNow.ToString('o')}
      Invoke-CinnaInstaller $context.installer $installation (Join-Path (Split-Path -Parent $ContextFile) 'install.log')
    }
    $dataDirectory=Get-CinnaDataDirectory $root
    try{
      $actual=Get-CinnaInstallation $root
      if(-not $actual -or $actual.version -ne $context.version -or $actual.directory -ne $installation.directory){throw 'Installed identity/version did not reach the expected target.'}
      & (Join-Path $PSScriptRoot 'verify-delivery.ps1') -ContextFile $ContextFile -InstalledDirectory $actual.directory -EvidenceFile (Join-Path (Split-Path -Parent $ContextFile) 'installed-validation.json')
      Restore-CinnaState $actual $priorState.windowState $dataDirectory
      $result.status='installed';$result.reason='validated';$result.rollbackBundle=$baseline;$result.installedDirectory=$actual.directory;$result.restoredState=$priorState.windowState
    }catch{
      $failure=$_.Exception.Message
      $proofFile=Join-Path (Split-Path -Parent $ContextFile) 'rollback-proof.json'
      $safe=$false
      if(Test-Path -LiteralPath $proofFile){
        $proof=Get-Content -LiteralPath $proofFile -Raw | ConvertFrom-Json -AsHashtable
        $old=Get-Content -LiteralPath (Join-Path $baseline 'receipt.json') -Raw | ConvertFrom-Json -AsHashtable
        $safe=$proof.passed -eq $true -and $proof.newInstallerSha256 -eq $verified.installerSha256 -and $proof.oldInstallerSha256 -eq $old.files['installer.exe'] -and $proof.preservesUserData -eq $true
      }
      if($safe){
        $failedInstallation=Get-CinnaInstallation $root
        if($failedInstallation){$null=Wait-CinnaIdleAndExit $failedInstallation $dataDirectory}
        Invoke-CinnaInstaller (Join-Path $baseline 'installer.exe') $installation (Join-Path (Split-Path -Parent $ContextFile) 'rollback.log')
        $oldManifest=Get-Content -LiteralPath (Join-Path $baseline 'installer.build.json') -Raw | ConvertFrom-Json
        if(-not (Test-CinnaInstalledPayload $installation.directory $oldManifest)){throw 'Rollback did not restore the verified old program files; preserve all diagnostics and recovery resources.'}
        $oldPaths=@{};foreach($item in $oldManifest.files){$oldPaths[$item.path]=$true}
        foreach($item in $manifest.files){
          if($oldPaths.ContainsKey($item.path)){continue}
          $file=[IO.Path]::GetFullPath((Join-Path $installation.directory $item.path))
          if(-not (Test-CinnaWithin $installation.directory $file)){throw 'Rollback cleanup path escaped the installation.'}
          Assert-CinnaPlainPath $file
          if((Test-Path -LiteralPath $file -PathType Leaf) -and (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -eq $item.sha256){Remove-Item -LiteralPath $file}
        }
        $restored=Get-CinnaInstallation $root
        if(-not $restored -or $restored.version -ne $oldManifest.version){throw 'Rollback version could not be confirmed.'}
        $restoreContext=Join-Path (Split-Path -Parent $ContextFile) 'restore-context.json'
        Write-CinnaJson $restoreContext @{root=$root;product=$context.product;version=$oldManifest.version;payload=$restored.directory;installer=(Join-Path $baseline 'installer.exe');buildRecord=(Join-Path $baseline 'installer.build.json');rollbackBundle=$baseline}
        & (Join-Path $PSScriptRoot 'verify-delivery.ps1') -ContextFile $restoreContext -InstalledDirectory $restored.directory -SealedPayload -EvidenceFile (Join-Path (Split-Path -Parent $ContextFile) 'restore-validation.json')
        Restore-CinnaState $restored $priorState.windowState $dataDirectory
        Write-CinnaJson (Join-Path (Split-Path -Parent $ContextFile) 'failure.json') @{phase='rolled-back';reason=$failure;restoredVersion=$restored.version}
        throw ('New version failed validation and the verified previous version was restored: '+$failure)
      }
      Write-CinnaJson (Join-Path (Split-Path -Parent $ContextFile) 'failure.json') @{phase='installed-validation-failed';reason=$failure;rollback='not proven safe; no user data was restored or overwritten'}
      throw ('Installed validation failed; safe post-install rollback is not established, so recovery resources were preserved: '+$failure)
    }
  }
  $result.completedAt=[DateTimeOffset]::UtcNow.ToString('o')
  $resultFile=Join-Path (Split-Path -Parent $ContextFile) 'installation-result.json'
  Write-CinnaJson $resultFile $result
  $completed=& node (Join-Path $PSScriptRoot 'cinna-delivery.mjs') promote --root $root --context $ContextFile --result $resultFile | ConvertFrom-Json
  if($LASTEXITCODE -ne 0){throw 'Installation state was saved; delivery promotion needs attention. Preserve the pending context.'}
  $pendingFile=Join-Path $root '.packaging\pending-upgrade.json'
  if($result.status -eq 'installed' -and (Test-Path -LiteralPath $pendingFile)){Remove-Item -LiteralPath $pendingFile}
  Write-Output $completed.installer
  foreach($warning in $completed.warnings){Write-Warning $warning}
}finally{
  Clear-CinnaMaintenanceRequest $dataDirectory
  if($locked){$gate.ReleaseMutex()}
  $gate.Dispose()
}
