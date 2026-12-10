[Setup]
AppId=Anyko.Windows.x64
AppName=Anyko
AppVersion={#ReleaseTag}
DefaultDirName={localappdata}\Programs\Anyko
OutputDir=.
OutputBaseFilename=Anyko-Setup-x64
SetupArchitecture=x64
ArchitecturesAllowed=x64compatible
PrivilegesRequired=lowest
Uninstallable=no
CreateUninstallRegKey=no
CloseApplications=no
DisableProgramGroupPage=yes
SetupMutex=AnykoWindowsSetup
ArchiveExtraction=full
WizardStyle=modern

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"

[Tasks]
Name: "desktopicon"; Description: "Создать ярлык на рабочем столе"; Check: CreateAppShortcut

[Icons]
Name: "{userprograms}\Anyko"; Filename: "{app}\Anyko.exe"; WorkingDir: "{app}"; Check: CreateAppShortcut
Name: "{userdesktop}\Anyko"; Filename: "{app}\Anyko.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\Anyko.exe"; Description: "Запустить Anyko"; Flags: nowait postinstall skipifsilent

[Code]
const
  ReleaseState = '.anyko-release.ini';

type
  TPackage = record
    Name, Archive, Hash: String;
    Roots: TArrayOfString;
    Needed: Boolean;
  end;

var
  Packages: array of TPackage;
  DownloadPage: TDownloadWizardPage;
  ExtractionPage: TExtractionWizardPage;
  AppRoot, Stage, OldFiles, NewFiles, MediaRoot: String;
  Moved, Saved: TArrayOfString;
  KeepStage: Boolean;

function CreateMutex(Attributes: NativeUInt; InitialOwner: Boolean; const Name: String): NativeUInt;
  external 'CreateMutexW@kernel32.dll stdcall';
function CloseHandle(Handle: NativeUInt): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';
function OpenDirectory(const Path: String; Access, Share: Cardinal; Security: NativeUInt;
  Creation, Flags: Cardinal; Template: NativeUInt): NativeUInt;
  external 'CreateFileW@kernel32.dll stdcall';
function FinalPath(Handle: NativeUInt; Buffer: String; Length, Flags: Cardinal): Cardinal;
  external 'GetFinalPathNameByHandleW@kernel32.dll stdcall';

procedure AddPackage(const Name, Archive, Hash: String; Roots: TArrayOfString);
var
  Index: Integer;
begin
  Index := GetArrayLength(Packages);
  SetArrayLength(Packages, Index + 1);
  Packages[Index].Name := Name;
  Packages[Index].Archive := Archive;
  Packages[Index].Hash := Hash;
  Packages[Index].Roots := Roots;
end;

procedure InitializeWizard;
begin
  AddPackage('application', '{#applicationFile}', '{#applicationHash}', ['Anyko.exe',
    'launcher.py', 'updates.py', 'complete.json', 'README.txt', 'components', 'migrator', 'web', 'licenses']);
  AddPackage('infrastructure', '{#infrastructureFile}', '{#infrastructureHash}', ['infrastructure']);
  AddPackage('recognition', '{#recognitionFile}', '{#recognitionHash}', ['mineru']);
  DownloadPage := CreateDownloadPage('Загрузка Anyko', 'Загружаются выбранные компоненты', nil);
  DownloadPage.ShowBaseNameInsteadOfUrl := True;
  ExtractionPage := CreateExtractionPage('Подготовка Anyko', 'Распаковываются проверенные компоненты', nil);
end;

function CreateAppShortcut: Boolean;
begin
  Result := ExpandConstant('{param:NOSHORTCUT|0}') <> '1';
end;

function Present(const Name: String): Boolean;
begin
  Result := FileExists(Name) or DirExists(Name);
end;

function RootsPresent(const Base: String; Roots: TArrayOfString): Boolean;
var
  Index: Integer;
begin
  Result := False;
  for Index := 0 to GetArrayLength(Roots) - 1 do
    if not Present(Base + '\' + Roots[Index]) then Exit;
  Result := True;
end;

procedure EnsureInstallDirectory;
var
  Entry: TFindRec;
begin
  if FileExists(AppRoot + '\Anyko.exe') and FileExists(AppRoot + '\complete.json') then Exit;
  if not FindFirst(AppRoot + '\*', Entry) then Exit;
  try
    repeat
      if (Entry.Name <> '.') and (Entry.Name <> '..') then
        RaiseException('Выберите пустую папку или папку с существующей установкой Anyko.');
    until not FindNext(Entry);
  finally
    FindClose(Entry);
  end;
end;

function ApplicationMutex: String;
begin
  { launcher.py uses the SHA-256 of the lowercased absolute installation path. }
  Result := 'Global\Anyko-' + GetSHA256OfString(Utf8Encode(AnsiLowercase(AppRoot)));
end;

procedure ResolveAppRoot;
var
  Handle: NativeUInt;
  Size: Cardinal;
  Buffer: String;
begin
  if not ForceDirectories(AppRoot) then RaiseException('Не удалось создать папку Anyko.');
  Handle := OpenDirectory(AppRoot, 0, 7, 0, 3, $02000000, 0);
  if Handle = NativeUInt(-1) then RaiseException('Не удалось открыть папку Anyko.');
  try
    SetLength(Buffer, 32768);
    Size := FinalPath(Handle, Buffer, Length(Buffer), 0);
    if (Size <= 4) or (Size >= Length(Buffer)) then RaiseException('Не удалось определить путь Anyko.');
    SetLength(Buffer, Size);
    AppRoot := RemoveBackslashUnlessRoot(Copy(Buffer, 5, Length(Buffer)));
  finally
    CloseHandle(Handle);
  end;
  if (ExtractFileDrive(AppRoot) = '') or (AppRoot = ExtractFileDrive(AppRoot) + '\') or
    (Pos('%', AppRoot) > 0) or (Pos('!', AppRoot) > 0) then
    RaiseException('Выберите отдельную локальную папку Anyko без символов % и !.');
end;

procedure EnsureStopped;
begin
  if CheckForMutexes(ApplicationMutex) then
    RaiseException('Закройте Anyko и дождитесь завершения работы приложения.');
end;

function PackageUrl(const Name: String): String;
var
  TestBase: String;
begin
  TestBase := ExpandConstant('{param:PACKAGEBASE|}');
  if Pos('http://127.0.0.1:', TestBase) = 1 then
    Result := TestBase + '/' + Name
  else
    Result := 'https://github.com/kindyakov/anyko/releases/download/{#ReleaseTag}/' + Name;
end;

procedure SelectPackages;
var
  Index: Integer;
begin
  for Index := 0 to GetArrayLength(Packages) - 1 do begin
    Packages[Index].Needed :=
      (GetIniString('packages', Packages[Index].Name, '', AppRoot + '\' + ReleaseState) <> Packages[Index].Hash)
      or not RootsPresent(AppRoot, Packages[Index].Roots);
    if not Packages[Index].Needed then Log('Keeping package ' + Packages[Index].Name);
  end;
end;

procedure PreparePackages;
var
  Index: Integer;
  HasDownloads: Boolean;
  LocalFile, ArchiveFile: String;
begin
  DownloadPage.Clear;
  ExtractionPage.Clear;
  HasDownloads := False;
  for Index := 0 to GetArrayLength(Packages) - 1 do begin
    if not Packages[Index].Needed then Continue;
    LocalFile := MediaRoot + '\' + Packages[Index].Archive;
    if FileExists(LocalFile) then begin
      ArchiveFile := LocalFile;
      Log('Verifying package ' + Packages[Index].Name);
      if CompareText(GetSHA256OfFile(LocalFile), Packages[Index].Hash) <> 0 then
        RaiseException('Неверная контрольная сумма: ' + Packages[Index].Archive);
    end else begin
      ArchiveFile := ExpandConstant('{tmp}\') + Packages[Index].Archive;
      DownloadPage.Add(PackageUrl(Packages[Index].Archive), Packages[Index].Archive, Packages[Index].Hash);
      HasDownloads := True;
    end;
    ExtractionPage.Add(ArchiveFile, NewFiles, True);
  end;
  if HasDownloads then begin
    DownloadPage.Show;
    try
      DownloadPage.Download;
    finally
      DownloadPage.Hide;
    end;
  end;
  Log('Extracting verified packages');
  ExtractionPage.Show;
  try
    ExtractionPage.Extract;
  finally
    ExtractionPage.Hide;
  end;
end;

procedure RecordMove(var List: TArrayOfString; const Name: String);
var
  Index: Integer;
begin
  Index := GetArrayLength(List);
  SetArrayLength(List, Index + 1);
  List[Index] := Name;
end;

procedure MoveFileOrDirectory(const Source, Destination: String);
begin
  if not RenameFile(Source, Destination) then
    RaiseException('Не удалось переместить ' + Source);
end;

procedure ReplaceRoot(const Name: String);
begin
  if Present(AppRoot + '\' + Name) then begin
    MoveFileOrDirectory(AppRoot + '\' + Name, OldFiles + '\' + Name);
    RecordMove(Saved, Name);
  end;
  MoveFileOrDirectory(NewFiles + '\' + Name, AppRoot + '\' + Name);
  RecordMove(Moved, Name);
end;

procedure RestoreRoots;
var
  Index: Integer;
  Name: String;
begin
  for Index := GetArrayLength(Moved) - 1 downto 0 do begin
    Name := Moved[Index];
    if not RenameFile(AppRoot + '\' + Name, NewFiles + '\' + Name) then KeepStage := True;
  end;
  for Index := GetArrayLength(Saved) - 1 downto 0 do begin
    Name := Saved[Index];
    if not RenameFile(OldFiles + '\' + Name, AppRoot + '\' + Name) then KeepStage := True;
  end;
end;

procedure ApplyPackages;
var
  Index, Entry: Integer;
  LockError: Integer;
  Lock: NativeUInt;
  State: String;
begin
  State := '[release]' + #13#10 + 'version={#ReleaseTag}' + #13#10 + '[packages]' + #13#10;
  for Index := 0 to GetArrayLength(Packages) - 1 do begin
    if Packages[Index].Needed and not RootsPresent(NewFiles, Packages[Index].Roots) then
      RaiseException('Неполный пакет: ' + Packages[Index].Name);
    State := State + Packages[Index].Name + '=' + Packages[Index].Hash + #13#10;
  end;
  if not SaveStringToFile(NewFiles + '\' + ReleaseState, State, False) then
    RaiseException('Не удалось записать версию Anyko.');
  Lock := CreateMutex(0, False, ApplicationMutex);
  LockError := DLLGetLastError;
  if (Lock = 0) or (LockError = 183) then begin
    if Lock <> 0 then CloseHandle(Lock);
    RaiseException('Не удалось заблокировать запуск Anyko. Закройте приложение и повторите попытку.');
  end;
  try
    try
      for Index := 0 to GetArrayLength(Packages) - 1 do begin
        if not Packages[Index].Needed then Continue;
        for Entry := 0 to GetArrayLength(Packages[Index].Roots) - 1 do
          ReplaceRoot(Packages[Index].Roots[Entry]);
      end;
      ReplaceRoot(ReleaseState);
    except
      RestoreRoots;
      RaiseException(GetExceptionMessage);
    end;
  finally
    CloseHandle(Lock);
  end;
end;

procedure CleanStage;
begin
  if (Stage <> '') and not KeepStage then
    if not DelTree(PathConvertNormalToSuper(Stage), True, True, True) then
      Log('Temporary files retained: ' + Stage);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if KeepStage then begin
    Result := 'Сначала восстановите файлы из резервной копии: ' + OldFiles;
    Exit;
  end;
  AppRoot := RemoveBackslashUnlessRoot(ExpandFileName(WizardDirValue));
  MediaRoot := ExpandConstant('{src}');
  if (Pos('%', AppRoot) > 0) or (Pos('!', AppRoot) > 0) or (AppRoot = ExtractFileDrive(AppRoot) + '\') then begin
    Result := 'Выберите отдельную папку Anyko без символов % и !.';
    Exit;
  end;
  SetArrayLength(Moved, 0);
  SetArrayLength(Saved, 0);
  try
    Log('Validating destination ' + AppRoot);
    EnsureInstallDirectory;
    ResolveAppRoot;
    Log('Resolved destination ' + AppRoot);
    EnsureStopped;
    SelectPackages;
    Stage := AppRoot + '\.anyko-' + ExtractFileName(ExpandConstant('{tmp}'));
    OldFiles := Stage + '\before';
    NewFiles := Stage + '\after';
    if not ForceDirectories(OldFiles) or not ForceDirectories(NewFiles) then
      RaiseException('Не удалось создать временную папку установки.');
    PreparePackages;
    ApplyPackages;
  except
    Result := GetExceptionMessage;
    if KeepStage then Result := Result + #13#10 + 'Резервная копия: ' + OldFiles;
  end;
  CleanStage;
end;
