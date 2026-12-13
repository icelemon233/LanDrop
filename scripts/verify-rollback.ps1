param([Parameter(Mandatory)][string]$ContextFile,[Parameter(Mandatory)][string]$BaselineDirectory,[Parameter(Mandatory)][string]$OldInstallationDirectory)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'cinna-windows.ps1')
$context=Get-Content -LiteralPath $ContextFile -Raw|ConvertFrom-Json -AsHashtable
$root=$context.root
$config=Get-Content -LiteralPath (Join-Path $root 'scripts\cinna-product.json') -Raw|ConvertFrom-Json
$old=Get-Content -LiteralPath (Join-Path $BaselineDirectory 'receipt.json') -Raw|ConvertFrom-Json -AsHashtable
$sourceNew=Get-Content -LiteralPath $context.sourceManifest -Raw|ConvertFrom-Json -AsHashtable
$sourceOld=Get-Content -LiteralPath (Join-Path $BaselineDirectory 'source.json') -Raw|ConvertFrom-Json -AsHashtable
function Read-Contract([string]$Archive,[string]$Name){
  $zip=[IO.Compression.ZipFile]::OpenRead($Archive)
  try{
    $entry=$zip.GetEntry($Name.Replace('\','/'));if(-not $entry){throw ('Data-contract source is absent: '+$Name)}
    $reader=[IO.StreamReader]::new($entry.Open(),[Text.Encoding]::UTF8,$true)
    try{return $reader.ReadToEnd().Replace("`r`n","`n")}finally{$reader.Dispose()}
  }finally{$zip.Dispose()}
}
$dataProof='unchanged source plus actual old/new/old synthetic round-trip'
$fanSessionChange=$false
$fanTimingChange=$false
foreach($file in $config.dataContractFiles){
  if((Read-Contract $context.sourceArchive $file) -ceq (Read-Contract (Join-Path $BaselineDirectory 'source.zip') $file)){continue}
  # The 1.3 worker adds optional session fields next to the existing custom profiles.
  # Pin both source revisions. The real new writer and legacy reader are exercised below.
  if($config.kind -eq 'fan' -and $file -ceq 'native/Core.cs' -and $old.version -eq '1.2.2' -and $context.version -eq '1.3.0' -and
     $sourceOld.dataContract[$file] -eq 'c273f45c3055f5f34a0d8c903d1f95222daadf5e2d6e42930b03fd567e6da2eb' -and
     $sourceNew.dataContract[$file] -eq 'c40845e4e4671ca776af850abe079f1527259b7c1bd16bf5ff3805a2f4df5320'){
    $fanSessionChange=$true
    continue
  }
  # 1.3.1 changes only the runtime ICheckedPort check and ControlSession timing.
  # Require the reviewed pair and compare both writers, including last-session data.
  if($config.kind -eq 'fan' -and $file -ceq 'native/Core.cs' -and $old.version -eq '1.3.0' -and $context.version -eq '1.3.1' -and
     $sourceOld.dataContract[$file] -eq 'c40845e4e4671ca776af850abe079f1527259b7c1bd16bf5ff3805a2f4df5320' -and
     $sourceNew.dataContract[$file] -eq '67c1bb6a85ee7146852303e261623a8620b7297e6197f5c0c27543e93f1909f1'){
    $fanTimingChange=$true
    continue
  }
  throw ('Data-contract source changed; implement and verify a migration-specific rollback before automatic upgrade: '+$file)
}
$checks=Join-Path $root ('.packaging\checks\compatibility-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $checks|Out-Null
$report=Join-Path $checks 'data-roundtrip.json'
if($config.kind -eq 'fan'){
  $compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  $checker=Join-Path $checks 'ProfileRoundtrip.exe'
  & $compiler /nologo /target:exe /codepage:65001 /r:System.Runtime.Serialization.dll ('/out:'+$checker) (Join-Path $PSScriptRoot 'ProfileRoundtrip.cs')
  if($LASTEXITCODE -ne 0){throw 'Data round-trip helper compilation failed.'}
  $oldExe=Join-Path $OldInstallationDirectory $config.executable;$newExe=Join-Path $context.payload $config.executable
  & $checker create $oldExe unused (Join-Path $checks 'old.json');if($LASTEXITCODE -ne 0){throw 'Old model fixture failed.'}
  & $checker read $newExe (Join-Path $checks 'old.json') (Join-Path $checks 'new.json');if($LASTEXITCODE -ne 0){throw 'New model could not read old fixture.'}
  & $checker read $oldExe (Join-Path $checks 'new.json') (Join-Path $checks 'restored.json');if($LASTEXITCODE -ne 0){throw 'Old model could not read new fixture.'}
  if([IO.File]::ReadAllText((Join-Path $checks 'old.json')) -cne [IO.File]::ReadAllText((Join-Path $checks 'restored.json'))){throw 'Profile values changed after round-trip.'}
  if($fanSessionChange){
    $active=Join-Path $checks 'active.json'
    $legacy=Join-Path $checks 'legacy-after-session.json'
    $forward=Join-Path $checks 'forward-after-downgrade.json'
    & $checker session $newExe (Join-Path $checks 'old.json') $active
    if($LASTEXITCODE -ne 0){throw 'New worker could not persist an isolated preset alongside custom profiles.'}
    & $checker read $oldExe $active $legacy
    if($LASTEXITCODE -ne 0){throw 'Old worker cannot read a 1.3 session.'}
    & $checker read $newExe $legacy $forward
    if($LASTEXITCODE -ne 0){throw 'New worker cannot reread the legacy rewrite.'}
    foreach($path in @($legacy,$forward)){
      if([IO.File]::ReadAllText((Join-Path $checks 'old.json')) -cne [IO.File]::ReadAllText($path)){throw 'Custom fan profiles changed during session migration.'}
    }
    $dataProof='1.2.2 to 1.3.0 optional session state. Actual preset commit plus legacy and current re-serialization preserve every custom profile. A legacy rewrite discards only the optional session selection.'
  }
  if($fanTimingChange){
    foreach($pair in @(@($oldExe,$newExe,'prior'),@($newExe,$oldExe,'candidate'))){
      $source=$pair[0];$other=$pair[1];$tag=$pair[2]
      $active=Join-Path $checks ($tag+'-active.json')
      $reread=Join-Path $checks ($tag+'-reread.json')
      $returned=Join-Path $checks ($tag+'-returned.json')
      & $checker session $source (Join-Path $checks 'old.json') $active
      if($LASTEXITCODE -ne 0){throw 'A session writer failed to persist its isolated preset.'}
      & $checker read $other $active $reread
      if($LASTEXITCODE -ne 0){throw 'A session reader rejected the other version.'}
      & $checker read $source $reread $returned
      if($LASTEXITCODE -ne 0){throw 'A session reader rejected returned data.'}
      $hash=(Get-FileHash -LiteralPath $active -Algorithm SHA256).Hash
      foreach($path in @($reread,$returned)){
        if((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $hash){throw 'A profile, exclusion, active preset or recovery identity changed during the timing update.'}
      }
    }
    $dataProof='1.3.0 and 1.3.1 both wrote active profiles. Both readers round-tripped every byte including exclusions, mode and session identity.'
  }
  Write-CinnaJson $report @{passed=$true;checks=$dataProof}
}elseif($config.kind -eq 'landrop'){
  $python=if(Test-Path -LiteralPath (Join-Path $root '.venv\Scripts\python.exe')){Join-Path $root '.venv\Scripts\python.exe'}else{'python'}
  & $python (Join-Path $root 'scripts\verify-data-roundtrip.py') --old (Join-Path $OldInstallationDirectory $config.executable) --new (Join-Path $context.payload $config.executable) --report $report
  if($LASTEXITCODE -ne 0){throw 'Actual frozen data round-trip failed.'}
}elseif($config.kind -eq 'network'){
  & node (Join-Path $root 'scripts\verify-data-roundtrip.mjs') $OldInstallationDirectory $context.payload $report
  if($LASTEXITCODE -ne 0){throw 'Actual native/preferences data round-trip failed.'}
}else{throw 'No compatible rollback adapter is available.'}
$result=Get-Content -LiteralPath $report -Raw|ConvertFrom-Json
if($result.passed -ne $true){throw 'Cross-version data checks did not pass.'}
$manifest=Get-Content -LiteralPath $context.buildRecord -Raw|ConvertFrom-Json
Write-CinnaJson (Join-Path (Split-Path -Parent $ContextFile) 'rollback-proof.json') @{schema=1;passed=$true;preservesUserData=$true;oldVersion=$old.version;newVersion=$context.version;oldInstallerSha256=$old.files['installer.exe'];newInstallerSha256=$manifest.sha256;dataContract=$dataProof;report=$report;validatedAt=[DateTimeOffset]::UtcNow.ToString('o')}
Write-Host ('PASS data-compatible rollback pair: '+$old.version+' -> '+$context.version+' -> '+$old.version)
