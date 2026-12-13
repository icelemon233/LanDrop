param([switch]$PackageOnly,[string]$Dotnet='dotnet')
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$product=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'cinna-product.json') -Raw|ConvertFrom-Json
Push-Location -LiteralPath $root
try{
  if($product.kind -eq 'fan'){
    & '.\scripts\build.ps1'
    & '.\scripts\build-installer.ps1' -PackageOnly:$PackageOnly
  }elseif($product.kind -eq 'landrop'){
    & node --test scripts/cinna-delivery.test.mjs scripts/cinna-release-policy.test.mjs;if($LASTEXITCODE -ne 0){throw 'Delivery policy tests failed'}
    & pnpm check;if($LASTEXITCODE -ne 0){throw 'Frontend checks failed'}
    & pnpm build;if($LASTEXITCODE -ne 0){throw 'Frontend build failed'}
    & pnpm test;if($LASTEXITCODE -ne 0){throw 'Frontend tests failed'}
    $python=if(Test-Path -LiteralPath '.venv\Scripts\python.exe'){Join-Path $root '.venv\Scripts\python.exe'}else{'python'}
    & $python -m unittest discover -s tests -v;if($LASTEXITCODE -ne 0){throw 'Backend tests failed'}
    & $python scripts/package.py;if($LASTEXITCODE -ne 0){throw 'Frozen application build failed'}
    $arguments=@('scripts/build_installer.py');if($PackageOnly){$arguments+='--package-only'}
    & $python @arguments;if($LASTEXITCODE -ne 0){throw 'Delivery failed'}
  }elseif($product.kind -eq 'network'){
    & '.\scripts\build.ps1' -Dotnet $Dotnet
    & pnpm package:dir;if($LASTEXITCODE -ne 0){throw 'Application bundle failed'}
    & '.\scripts\build-installer.ps1' -PackageOnly:$PackageOnly
  }else{throw 'This adapter supports the three Windows projects; retain other platforms native tooling.'}
}finally{Pop-Location}
