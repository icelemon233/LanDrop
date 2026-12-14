// Inno elevates the original setup EXE. Keep the published filename and
// prepare a private, byte-identical named entry for a machine-wide install.
function InstallationEntry: String;
var Folder: String; Named: Boolean;
begin
  Result := ExpandConstant('{srcexe}');
  Named := UiAllUsers;
#ifdef QaRoot
  Named := Named or HasParameter('CINNAQAENTRY');
#endif
  if not Named then exit;
  Folder := ExpandConstant('{tmp}\maintenance');
  if HasPathLink(Folder) or (not DirExists(Folder) and not CreateDir(Folder)) then begin
    Result := ''; exit;
  end;
  Result := AddBackslash(Folder) + '{#ProductName} - 安装程序.exe';
end;

function UseNamedUninstaller: Boolean;
begin
  Result := IsAdminInstallMode;
#ifdef QaRoot
  // Test the same handoff without elevation or any machine-wide registration.
  Result := Result or HasParameter('CINNAQAENTRY');
#endif
end;

function UninstallEntryPath: String;
begin
  Result := ExpandConstant('{app}\{#UninstallEntry}');
end;

function CheckUninstallEntry: String;
var Expected, Entry: String; Count: Integer;
begin
  Result := '';
  if not UseNamedUninstaller then exit;
  Entry := UninstallEntryPath;
  if HasPathLink(Entry) or DirExists(Entry) or
    (FileExists(Entry) and
      (not SamePath(RegisteredUninstaller(InnoKey), Entry) or
       not RegQueryStringValue(SelectedRoot, InnoKey, 'CinnaUninstallEntrySHA256', Expected) or
       (CompareText(GetSHA256OfFile(Entry), Expected) <> 0))) then begin
    Result := '安装目录中已有同名的其他文件，请检查后重试：{#UninstallEntry}';
    exit;
  end;
  Count := GetArrayLength(Manifest);
  if (Count > 0) and (Manifest[Count - 1] = '{#UninstallEntry}') then exit;
  SetArrayLength(Manifest, Count + 1);
  Manifest[Count] := '{#UninstallEntry}';
end;

procedure RegisterUninstallEntry;
var Engine, Entry: String;
begin
  if not UseNamedUninstaller then exit;
  Engine := ExpandConstant('{uninstallexe}');
  Entry := UninstallEntryPath;
  // The original Inno EXE and its numbered data file stay in place for upgrade,
  // cancellation and removal. Only the two public commands use our entry.
  if not SamePath(RegisteredUninstaller(InnoKey), Engine) or
     not SamePath(ExtractFileDir(Engine), ExpandConstant('{app}')) or HasPathLink(Engine) or
     not RegWriteStringValue(SelectedRoot, InnoKey, 'CinnaUninstallEngine', ExtractFileName(Engine)) or
     not RegWriteStringValue(SelectedRoot, InnoKey, 'CinnaUninstallSHA256', GetSHA256OfFile(Engine)) or
     not RegWriteStringValue(SelectedRoot, InnoKey, 'CinnaUninstallEntrySHA256', GetSHA256OfFile(Entry)) or
     not RegWriteStringValue(SelectedRoot, InnoKey, 'UninstallString', '"' + Entry + '"') or
     not RegWriteStringValue(SelectedRoot, InnoKey, 'QuietUninstallString', '"' + Entry + '" /SILENT') then
    RaiseException('无法登记卸载入口，请使用原安装包修复。');
end;
