param([Parameter(Mandatory)][string]$InputManifest,[Parameter(Mandatory)][string]$OutputFile)
$ErrorActionPreference='Stop'
$record=Get-Content -LiteralPath $InputManifest -Raw | ConvertFrom-Json -AsHashtable
$root=[IO.Path]::GetFullPath($record.root)
$output=[IO.Path]::GetFullPath($OutputFile)
$managed=Join-Path $root '.packaging'
if(-not $output.StartsWith($managed+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Source archive must remain in the project packaging directory.'}
if(Test-Path -LiteralPath $output){throw 'Source snapshot already exists.'}
$stream=[IO.File]::Open($output,[IO.FileMode]::CreateNew)
$archive=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create,$false)
try {
  foreach($name in ($record.files.Keys | Sort-Object)) {
    $file=[IO.Path]::GetFullPath((Join-Path $root $name))
    if(-not $file.StartsWith($root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Source path escapes the project.'}
    if((Get-Item -LiteralPath $file).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Source links are not accepted.'}
    if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $record.files[$name]){throw ('Source changed: '+$name)}
    $entry=$archive.CreateEntry($name.Replace('\','/'),[IO.Compression.CompressionLevel]::Optimal)
    $entry.LastWriteTime=[DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
    $sourceStream=[IO.File]::OpenRead($file); $destination=$entry.Open()
    try {$sourceStream.CopyTo($destination)} finally {$destination.Dispose();$sourceStream.Dispose()}
  }
} finally {$archive.Dispose();$stream.Dispose()}
