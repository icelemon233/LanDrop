param([Parameter(Mandatory)][string]$ContextFile,[string]$InstalledDirectory,[string]$EvidenceFile,[switch]$SealedPayload)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'cinna-windows.ps1')
$context=Get-Content -LiteralPath $ContextFile -Raw | ConvertFrom-Json -AsHashtable
$root=[IO.Path]::GetFullPath($context.root)
$config=Get-Content -LiteralPath (Join-Path $root 'scripts\cinna-product.json') -Raw | ConvertFrom-Json
$manifest=Get-Content -LiteralPath $context.buildRecord -Raw | ConvertFrom-Json
if($SealedPayload){
  if(-not $context.rollbackBundle){throw 'A sealed rollback bundle is required.'}
  $sealed=& node (Join-Path $root 'scripts\cinna-delivery.mjs') check-bundle --root $root --directory $context.rollbackBundle | ConvertFrom-Json
  if($LASTEXITCODE -ne 0 -or $sealed.version -ne $context.version -or $sealed.files.'installer.exe' -ne $manifest.sha256){throw 'Rollback bundle validation failed.'}
}
$payload=if($InstalledDirectory){[IO.Path]::GetFullPath($InstalledDirectory)}else{$context.payload}
if(-not (Test-CinnaInstalledPayload $payload $manifest)){throw 'Actual application files differ from the verified installer payload.'}
$exe=Join-Path $payload $config.executable
if(([version](Get-Item -LiteralPath $exe).VersionInfo.FileVersion.Trim()).ToString(3) -ne $context.version){throw 'Actual application version differs from the candidate.'}
$reportRoot=Join-Path $root ('.packaging\checks\'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $reportRoot | Out-Null
if($config.kind -eq 'fan'){
  foreach($mode in @('self-test','smoke')){
    $report=Join-Path $reportRoot ($mode+'.txt')
    $arguments=if($mode -eq 'self-test'){@('--self-test',('"'+$report+'"'))}else{@('--smoke',('"'+$report+'"'),('"'+(Join-Path $reportRoot 'desktop.png')+'"'))}
    $process=Start-Process -FilePath $exe -ArgumentList $arguments -WorkingDirectory $reportRoot -WindowStyle Hidden -PassThru
    if(-not $process.WaitForExit(120000)){throw 'Isolated application check did not finish normally; keep its diagnostics.'}
    if($process.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $report)){throw ('Isolated application check failed: '+$reportRoot)}
  }
}elseif($config.kind -eq 'landrop'){
  $python=if(Test-Path -LiteralPath (Join-Path $root '.venv\Scripts\python.exe')){Join-Path $root '.venv\Scripts\python.exe'}else{'python'}
  $verifyArgs=@((Join-Path $root 'scripts\verify-delivery.py'),'--context',$ContextFile,'--payload',$payload,'--report',(Join-Path $reportRoot 'packaged.json'))
  if($SealedPayload){$verifyArgs+='--sealed'}
  & $python @verifyArgs
  if($LASTEXITCODE -ne 0){throw 'Packaged LanDrop validation failed.'}
}elseif($config.kind -eq 'network'){
  if($SealedPayload){& node (Join-Path $root 'scripts\check-native-version.mjs') $payload $context.version}
  else{& node (Join-Path $root 'scripts\verify-package.mjs') --context $ContextFile --payload $payload}
  if($LASTEXITCODE -ne 0){throw 'Packaged NetworkToolbox validation failed.'}
  $profile=Join-Path $root ('.runtime\delivery-'+[Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $profile | Out-Null
  $argsList=@('--ui-qa',('--user-data-dir='+$profile),'--ui-qa-hidden')
  $process=Start-Process -FilePath $exe -ArgumentList $argsList -WorkingDirectory $reportRoot -WindowStyle Hidden -PassThru
  try{
    $metrics=Join-Path $profile 'qa-window-metrics.json';$ready=$false
    for($i=0;$i -lt 45;$i++){
      if($process.HasExited){throw 'Packaged renderer exited during initialization.'}
      if(Test-Path -LiteralPath $metrics){
        $observation=Get-Content -LiteralPath $metrics -Raw | ConvertFrom-Json -AsHashtable
        if($observation.ContainsKey('rendererReady')){$ready=$observation.rendererReady -and $observation.version -eq $context.version}else{$ready=$observation.bounds.width -ge 920}
        if($ready){break}
      }
      Start-Sleep -Seconds 1
    }
    if(-not $ready){throw 'The packaged renderer did not complete its isolated startup.'}
    Copy-Item -LiteralPath $metrics -Destination (Join-Path $reportRoot 'window.json')
  }finally{
    Start-Process -FilePath $exe -ArgumentList ($argsList+'--request-exit') -WorkingDirectory $reportRoot -WindowStyle Hidden -Wait | Out-Null
    if(-not $process.WaitForExit(30000)){throw 'The packaged QA application did not exit normally.'}
  }
}else{throw 'Unsupported Windows delivery adapter.'}
$result=@{schema=1;passed=$true;product=$context.product;version=$context.version;installerSha256=$manifest.sha256;actualPayload=$payload;reports=$reportRoot;simulation='isolated application state; no physical control or network configuration applied';validatedAt=[DateTimeOffset]::UtcNow.ToString('o')}
if(-not $EvidenceFile){$EvidenceFile=Join-Path (Split-Path -Parent $ContextFile) 'validation.json'}
Write-CinnaJson $EvidenceFile $result
Write-Host ('PASS final packaged application: '+$context.product+' '+$context.version)
