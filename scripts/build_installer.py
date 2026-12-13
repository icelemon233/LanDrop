"""Build, verify, and deliver an installer without exposing intermediate artifacts."""
from __future__ import annotations
import argparse
import json
import shutil
import subprocess
from pathlib import Path
from source_manifest import runtime_manifest

root=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument('--compiler',type=Path)
parser.add_argument('--qa-root',type=Path)
parser.add_argument('--output',type=Path)
parser.add_argument('--webview-bootstrapper',type=Path)
parser.add_argument('--package-only',action='store_true')
parser.add_argument('--candidate-only',action='store_true')
args=parser.parse_args()
version=json.loads((root/'landrop/version.json').read_text('utf-8'))['version']
manifest=json.loads((root/'.packaging/work'/version/'build-manifest.json').read_text('utf-8'))
if manifest['version']!=version or manifest['runtimeSources']!=runtime_manifest(root):
    raise SystemExit('Application sources changed. Rebuild the frozen executable first.')
payload=root/'.packaging/payload'/version
if not (payload/'LanDrop.exe').is_file():raise SystemExit('Build the frozen executable first.')
for source,name in [(root/'resources/app.ico','app.ico'),(root/'docs/使用说明.txt','使用说明.txt'),(root/'THIRD_PARTY_NOTICES.txt','THIRD_PARTY_NOTICES.txt')]:
    shutil.copy2(source,payload/name)
context=None
if args.qa_root:
    output=args.output or args.qa_root/'LanDrop-inno-qa.exe'
    records=args.qa_root/'records'
else:
    if args.output:raise SystemExit('Production delivery uses installers/; use --package-only to skip the daily upgrade.')
    context=json.loads(subprocess.check_output(['node',str(root/'scripts/cinna-delivery.mjs'),'prepare','--root',str(root)],cwd=root,text=True,encoding='utf-8'))
    output=Path(context['installer'])
    records=Path(context['contextFile']).parent
command=['pwsh','-NoProfile','-File',str(root/'installer/inno/build.ps1'),'-PayloadDirectory',str(payload),'-Version',version,'-OutputFile',str(output.resolve()),'-RecordDirectory',str(records.resolve())]
for name,value in [('-CompilerPath',args.compiler),('-QaRoot',args.qa_root),('-WebViewBootstrapper',args.webview_bootstrapper)]:
    if value:command.extend([name,str(value.resolve())])
subprocess.run(command,cwd=root,check=True)
if context:
    if args.candidate_only:print(context['contextFile'])
    else:
        command=['pwsh','-NoProfile','-File',str(root/'scripts/complete-delivery.ps1'),'-ContextFile',context['contextFile']]
        if args.package_only:command.append('-PackageOnly')
        subprocess.run(command,cwd=root,check=True)
