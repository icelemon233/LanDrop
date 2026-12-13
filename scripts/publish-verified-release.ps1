param(
  [Parameter(Mandatory)][string]$Version,
  [Parameter(Mandatory)][string]$Title,
  [Parameter(Mandatory)][string]$NotesFile,
  [Parameter(Mandatory)][string[]]$Files
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
if($Version -notmatch '^\d+\.\d+\.\d+$'){throw 'Use a semantic application version.'}
if(-not $env:GITHUB_REPOSITORY -or -not $env:GH_TOKEN){throw 'Run with the repository release identity and GitHub token.'}
$projectRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$product=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'cinna-product.json') -Raw | ConvertFrom-Json
if((& git status --porcelain | Out-String).Trim()){throw 'Commit the reviewed source before publishing; a dirty build cannot be represented by the release tag.'}
$state=Get-Content -LiteralPath (Join-Path $projectRoot '.packaging\state.json') -Raw | ConvertFrom-Json -AsHashtable
$current=$state.targets['windows/x64/stable'].current
if(-not $current -or $current.version -ne $Version){throw 'No validated current delivery matches this release.'}
$primary=@($Files|Where-Object {[IO.Path]::GetFullPath($_) -eq [IO.Path]::GetFullPath($current.installer)})
if($primary.Count -ne 1 -or (Get-FileHash -LiteralPath $primary[0] -Algorithm SHA256).Hash.ToLowerInvariant() -ne $current.sha256){throw 'The verified installer must be included unchanged.'}
$publishRepo=$env:GITHUB_REPOSITORY
$publishTag='v'+$Version
$publishCommit=(& git rev-parse HEAD).Trim()
$publishTagCommit=(& git rev-parse ($publishTag+'^{}')).Trim()
if($LASTEXITCODE -ne 0 -or $publishTagCommit -ne $publishCommit){throw 'Release tag and verified source commit differ.'}
foreach($publishFile in $Files){if(-not (Test-Path -LiteralPath $publishFile -PathType Leaf)){throw ('Missing release asset: '+$publishFile)}}
$publishReleases=@((& gh api ('repos/'+$publishRepo+'/releases?per_page=100') | ConvertFrom-Json))
if($LASTEXITCODE -ne 0){throw 'Release inventory failed.'}
$publishExisting=@($publishReleases | Where-Object tag_name -eq $publishTag)
if($publishExisting.Count -gt 1 -or ($publishExisting.Count -eq 1 -and -not $publishExisting[0].draft)){throw 'A published version cannot be overwritten; increment the application version.'}
if($publishExisting.Count -eq 0){
  & gh release create $publishTag --repo $publishRepo --draft --verify-tag --title $Title --notes-file $NotesFile
  if($LASTEXITCODE -ne 0){throw 'Release draft creation failed.'}
}
& gh release upload $publishTag @Files --repo $publishRepo --clobber
if($LASTEXITCODE -ne 0){throw 'Release upload failed.'}
$publishDrafts=@((& gh api ('repos/'+$publishRepo+'/releases?per_page=100') | ConvertFrom-Json) | Where-Object tag_name -eq $publishTag)
if($LASTEXITCODE -ne 0 -or $publishDrafts.Count -ne 1 -or -not $publishDrafts[0].draft){throw 'Expected the release to remain unpublished during asset verification.'}
$publishDraft=$publishDrafts[0]
foreach($publishFile in $Files){
  $publishName=[IO.Path]::GetFileName($publishFile)
  $publishAsset=@($publishDraft.assets | Where-Object name -eq $publishName)
  $publishDigest='sha256:'+(Get-FileHash -LiteralPath $publishFile -Algorithm SHA256).Hash.ToLowerInvariant()
  if($publishAsset.Count -ne 1 -or $publishAsset[0].digest -ne $publishDigest -or $publishAsset[0].size -ne (Get-Item -LiteralPath $publishFile).Length){throw ('Uploaded asset mismatch: '+$publishName)}
}
& gh release edit $publishTag --repo $publishRepo --draft=false --latest
if($LASTEXITCODE -ne 0){throw 'Verified release publication failed.'}
$publishCurrent=& gh api ('repos/'+$publishRepo+'/releases/tags/'+$publishTag) | ConvertFrom-Json
if($LASTEXITCODE -ne 0 -or $publishCurrent.draft){throw 'Published release could not be confirmed.'}
# A verified marker links published asset digests to the checked local delivery.
$markerAssets=[ordered]@{}
foreach($file in $Files){$markerAssets[[IO.Path]::GetFileName($file)]=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()}
$marker=@{schema=1;product=$product.name;version=$Version;assets=$markerAssets}|ConvertTo-Json -Compress -Depth 5
$publishNotes=Join-Path $projectRoot ('.packaging\publish-notes-'+[Guid]::NewGuid().ToString('N')+'.md')
[IO.File]::WriteAllText($publishNotes,([IO.File]::ReadAllText([IO.Path]::GetFullPath($NotesFile))+[Environment]::NewLine+'<!-- cinna-verified-release: '+$marker+' -->'+[Environment]::NewLine),[Text.UTF8Encoding]::new($false))
& gh release edit $publishTag --repo $publishRepo --notes-file $publishNotes
if($LASTEXITCODE -ne 0){throw 'Published verification marker could not be recorded; no old release was removed.'}
$inventory=@()
$page=1
while($true){
  $batch=@((& gh api ('repos/'+$publishRepo+'/releases?per_page=100&page='+$page)|ConvertFrom-Json))
  if($LASTEXITCODE -ne 0){throw 'Release inventory failed; preserving history.'}
  $inventory+=$batch
  if($batch.Count -lt 100){break};$page++
}
$inventoryFile=Join-Path $projectRoot '.packaging\release-inventory.json'
$inventory|ConvertTo-Json -Depth 15|Set-Content -LiteralPath $inventoryFile -Encoding utf8NoBOM
$plan=& node (Join-Path $PSScriptRoot 'cinna-release-policy.mjs') $inventoryFile ([string]$publishCurrent.id) $product.name | ConvertFrom-Json
if($LASTEXITCODE -ne 0){throw 'Release cleanup could not be proven safe.'}
foreach($releaseId in $plan.deleteReleases){
  if([string]$releaseId -notmatch '^\d+$'){throw 'Invalid release identity'}
  & gh api --method DELETE ('repos/'+$publishRepo+'/releases/'+$releaseId)
  if($LASTEXITCODE -ne 0){throw 'Old release cleanup failed.'}
}
foreach($assetId in $plan.deleteAssets){
  if([string]$assetId -notmatch '^\d+$'){throw 'Invalid asset identity'}
  & gh api --method DELETE ('repos/'+$publishRepo+'/releases/assets/'+$assetId)
  if($LASTEXITCODE -ne 0){throw 'Old target asset cleanup failed.'}
}
foreach($warning in $plan.warnings){Write-Warning $warning}
Write-Output ('Published and verified '+$publishCurrent.html_url)
