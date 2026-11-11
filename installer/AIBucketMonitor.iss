; AI Bucket Monitor - Inno Setup 6 installer script.
; Copyright (c) 2026 AJACE Holdings LLC. Released under the MIT License (see LICENSE).
;
; Normally built through the project:   npm run package
; (scripts\build-installer.ps1 stages the program folder, then runs ISCC with the defines below).
; By hand:
;   ISCC.exe /DMyAppVersion=1.0.0 /DStageDir=..\release\stage installer\AIBucketMonitor.iss
;
; Per-user install: no administrator rights, nothing outside the user's profile, no services.
; The user's data (%LOCALAPPDATA%\AIBucketMonitor) is never part of the program folder, so updates
; keep every setting, and uninstalling keeps the data unless the user chooses to delete it.

#ifndef MyAppVersion
  #define MyAppVersion "0.0.0"
#endif
; Four numeric parts, for the file's version resource (MyAppVersion may carry a suffix such as -beta.1).
#ifndef MyVersionInfo
  #define MyVersionInfo "0.0.0.0"
#endif
; The staged program folder produced by scripts\stage-release.ps1 (relative paths are from this file).
#ifndef StageDir
  #define StageDir "..\release\stage"
#endif
#ifndef OutputDir
  #define OutputDir "..\release"
#endif

#define MyAppName "AI Bucket Monitor"
#define MyAppPublisher "AJACE Holdings LLC"
#define MyAppExeName "AIBucketMonitor.exe"
#define MyRunValueName "AIBucketMonitor"

[Setup]
; Never change this GUID: it is how Windows (and later versions of this installer) recognise the app.
AppId={{C831B7FD-5AD8-4ABD-9419-30911E0A5216}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppCopyright=Copyright (c) 2026 {#MyAppPublisher}
VersionInfoVersion={#MyVersionInfo}
VersionInfoCompany={#MyAppPublisher}
VersionInfoProductName={#MyAppName}
; The numeric product version must be four numbers; the text one carries a suffix such as -beta.1.
VersionInfoProductVersion={#MyVersionInfo}
VersionInfoProductTextVersion={#MyAppVersion}
VersionInfoDescription={#MyAppName} Setup
VersionInfoCopyright=Copyright (c) 2026 {#MyAppPublisher}

; Per-user install, always: no UAC prompt, and no way to turn it into a machine-wide one.
PrivilegesRequired=lowest
DefaultDirName={localappdata}\Programs\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
; The folder page is shown on a first install only, so an update always replaces the copy that is
; there (moving it would leave the old one running). See InsideProfile below for which folders.
DisableDirPage=auto
UsePreviousAppDir=yes
UsePreviousTasks=yes

; Windows 10 or 11, 64-bit (the bundled Node.js runtime is 64-bit).
MinVersion=10.0.17763
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

WizardStyle=modern
SetupIconFile=..\assets\ai-bucket-monitor.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}
LicenseFile={#StageDir}\LICENSE
InfoBeforeFile=what-this-app-does.txt

OutputDir={#OutputDir}
OutputBaseFilename=AIBucketMonitor-Setup-{#MyAppVersion}
Compression=lzma2/ultra64
SolidCompression=yes
; The running copy is stopped by the [Code] section below (it knows which processes are its own),
; so Windows Restart Manager is not asked to close anything.
CloseApplications=no
RestartApplications=no
ShowLanguageDialog=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Shortcuts:"
Name: "startwithwindows"; Description: "&Start AI Bucket Monitor when I sign in to Windows"; GroupDescription: "Startup:"; Flags: unchecked

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
; An update replaces these folders completely, so files that a newer version no longer has (old
; hashed dashboard bundles, removed modules) do not pile up. They hold program files only.
Type: filesandordirs; Name: "{app}\dist"
Type: filesandordirs; Name: "{app}\server"
Type: filesandordirs; Name: "{app}\shared"
Type: filesandordirs; Name: "{app}\src"
Type: filesandordirs; Name: "{app}\scripts"
Type: filesandordirs; Name: "{app}\bridge"
Type: filesandordirs; Name: "{app}\claude-plugin"
Type: filesandordirs; Name: "{app}\assets"
Type: filesandordirs; Name: "{app}\node_modules"
Type: filesandordirs; Name: "{app}\node"

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Comment: "Open the AI Bucket Monitor dashboard"; Check: WantStartMenuIcons
Name: "{group}\Stop {#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Parameters: "--exit"; WorkingDir: "{app}"; Comment: "Stop the server and close the tray icon"; Check: WantStartMenuIcons
Name: "{group}\Reset admin password"; Filename: "{app}\{#MyAppExeName}"; Parameters: "--reset-password"; WorkingDir: "{app}"; Comment: "Set a new dashboard password"; Check: WantStartMenuIcons
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"; Check: WantStartMenuIcons
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Tasks: desktopicon

; "Start with Windows" has no [Registry] entry: the tray menu's switch writes and removes the same
; value, so what Setup does with it on an update depends on what it is now (ApplyStartWithWindows).

[Run]
; Silent updates bring the tray back up if it was running before (without opening a browser tab).
Filename: "{app}\{#MyAppExeName}"; Parameters: "--no-browser"; Flags: nowait runasoriginaluser; Check: RestartAfterSilentUpdate
Filename: "{app}\{#MyAppExeName}"; Description: "Launch {#MyAppName}"; Flags: nowait postinstall skipifsilent runasoriginaluser

[UninstallDelete]
; The program's own folders (a normal uninstall removes the files Setup installed; this also removes
; anything the program created inside them). The data folder is handled in the code below.
Type: filesandordirs; Name: "{app}\dist"
Type: filesandordirs; Name: "{app}\server"
Type: filesandordirs; Name: "{app}\shared"
Type: filesandordirs; Name: "{app}\src"
Type: filesandordirs; Name: "{app}\scripts"
Type: filesandordirs; Name: "{app}\bridge"
Type: filesandordirs; Name: "{app}\claude-plugin"
Type: filesandordirs; Name: "{app}\assets"
Type: filesandordirs; Name: "{app}\node_modules"
Type: filesandordirs; Name: "{app}\node"

[Code]
const
  RunKey = 'Software\Microsoft\Windows\CurrentVersion\Run';
  RunValue = '{#MyRunValueName}';
  ExitStoppedRunningCopy = 10;

var
  // A running copy was stopped for this update.
  WasRunning: Boolean;
  // The program was in the chosen folder before Setup changed anything: this is an update.
  IsUpdate: Boolean;
  // The Tasks page has been given its starting state.
  TasksPageSeen: Boolean;

// "AIBucketMonitor.exe --exit" asks the running copy (if any) to stop its server and exit, then
// makes sure no node.exe from this program folder is left. Exit code 0: nothing was running.
// 10: a running copy was stopped. Anything else: something could not be stopped.
// When Windows can't start the program at all (the file is damaged, or security software blocks
// it), no copy of it is known to run, and refusing would leave no way to repair or remove the app:
// Setup and the uninstaller carry on. A copy that does run then shows up as files in use.
function StopRunningCopy(const AppDir: String; var Stopped: Boolean): Boolean;
var
  Exe: String;
  Code: Integer;
begin
  Result := True;
  Stopped := False;
  Exe := AppDir + '\{#MyAppExeName}';
  if not FileExists(Exe) then
    Exit;
  if not Exec(Exe, '--exit', AppDir, SW_HIDE, ewWaitUntilTerminated, Code) then
  begin
    Log(Format('Could not start %s to stop a running copy (%s); carrying on.', [Exe, SysErrorMessage(Code)]));
    Exit;
  end;
  if Code = ExitStoppedRunningCopy then
    Stopped := True
  else if Code <> 0 then
    Result := False;
end;

// Inside a packaged app (the Claude desktop app's Code tab, for one) Windows gives programs a private
// copy of the registry and of new folders in %LOCALAPPDATA%, and nothing there reaches the real ones:
// an install would never show in Settings > Apps, and an uninstall would delete the files but leave
// the real Apps entry, pointing at an uninstaller that is gone. Same check as
// server\lib\packageContainer.ts: where does a new folder in %LOCALAPPDATA% really go?
function InsidePackage(): Boolean;
var
  Local, Name: String;
  F: TFindRec;
begin
  Result := False;
  Local := ExpandConstant('{localappdata}');
  Name := '.abm-probe-' + Format('%.8x%.8x', [Random($7FFFFFFF), Random($7FFFFFFF)]);
  if not CreateDir(Local + '\' + Name) then
    Exit;
  if FindFirst(Local + '\Packages\*', F) then
  begin
    try
      repeat
        if DirExists(Local + '\Packages\' + F.Name + '\LocalCache\Local\' + Name) then
          Result := True;
      until Result or not FindNext(F);
    finally
      FindClose(F);
    end;
  end;
  RemoveDir(Local + '\' + Name);
end;

// The app runs code from its folder (and Claude Code runs its status line from there), so the folder
// must be one only this account can change. Folders under the user's own profile are; folders
// elsewhere, such as C:\ or a shared drive, usually let every account on the PC change files.
function InsideProfile(const Dir: String): Boolean;
var
  Profile: String;
begin
  Profile := GetEnv('USERPROFILE');
  Result := (Profile <> '') and (Pos(AddBackslash(Lowercase(Profile)), AddBackslash(Lowercase(Dir))) = 1);
end;

function DefaultAppDir(): String;
begin
  Result := ExpandConstant('{localappdata}\Programs\{#MyAppName}');
end;

function OutsideProfileMessage(): String;
begin
  Result := 'Choose a folder inside your own user folder, for example:' + #13#10 + DefaultAppDir() + #13#10#13#10 +
    'Folders elsewhere, such as C:\ or a shared drive, can usually be changed by other accounts on this PC, ' +
    'and {#MyAppName} runs programs from its folder.';
end;

function NotOwnFolderMessage(const Dir: String): String;
begin
  Result := 'Choose a new or empty folder for {#MyAppName}, for example:' + #13#10 + DefaultAppDir() + #13#10#13#10 +
    'This folder already has other things in it:' + #13#10 + Dir + #13#10#13#10 +
    'Setup replaces, and the uninstaller deletes, folders such as src, scripts and node_modules inside the ' +
    'program folder, so it must not share a folder with anything else.';
end;

// True when the folder has anything in it.
function FolderHasFiles(const Dir: String): Boolean;
var
  F: TFindRec;
begin
  Result := False;
  if FindFirst(AddBackslash(Dir) + '*', F) then
  begin
    try
      repeat
        if (F.Name <> '.') and (F.Name <> '..') then
          Result := True;
      until Result or not FindNext(F);
    finally
      FindClose(F);
    end;
  end;
end;

// Setup replaces whole folders inside the program folder, and the uninstaller deletes them, so the
// folder must be this app's own: the usual one, a new or empty folder, or an earlier install of this
// app. Never the user folder itself, or a folder that already holds something else.
function FolderProblem(const Dir: String): String;
var
  D: String;
begin
  Result := '';
  D := RemoveBackslashUnlessRoot(Dir);
  if not InsideProfile(D) then
    Result := OutsideProfileMessage()
  else if CompareText(D, RemoveBackslashUnlessRoot(GetEnv('USERPROFILE'))) = 0 then
    Result := NotOwnFolderMessage(D)
  else if (CompareText(D, DefaultAppDir()) <> 0) and DirExists(D) and FolderHasFiles(D) and
    not FileExists(AddBackslash(D) + '{#MyAppExeName}') then
    Result := NotOwnFolderMessage(D);
end;

function InitializeSetup(): Boolean;
begin
  Result := not InsidePackage();
  if not Result then
    SuppressibleMsgBox('Setup can''t run from inside another app''s terminal, such as the Claude desktop app''s Code tab: ' +
      'Windows would keep this install where Settings > Apps can''t see it.' + #13#10#13#10 +
      'Run the installer from File Explorer instead.', mbError, MB_OK, IDOK);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Problem: String;
begin
  Result := True;
  if CurPageID = wpSelectDir then
  begin
    Problem := FolderProblem(WizardDirValue);
    if Problem <> '' then
    begin
      MsgBox(Problem, mbError, MB_OK);
      Result := False;
    end;
  end;
end;

// True when "Start with Windows" is on for the copy in this folder.
function RunValuePointsAt(const AppDir: String): Boolean;
var
  Data: String;
begin
  Result := RegQueryStringValue(HKCU, RunKey, RunValue, Data) and (Pos(Lowercase(AppDir), Lowercase(Data)) > 0);
end;

// On an update the Tasks page starts from what "Start with Windows" is now, which the tray menu's
// switch may have changed since, and not from what was ticked at the last install.
procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpSelectTasks) and not TasksPageSeen then
  begin
    TasksPageSeen := True;
    if FileExists(AddBackslash(WizardDirValue) + '{#MyAppExeName}') then
    begin
      if RunValuePointsAt(WizardDirValue) then
        WizardSelectTasks('startwithwindows')
      else
        WizardSelectTasks('!startwithwindows');
    end;
  end;
end;

function TasksOnCommandLine(): Boolean;
begin
  Result := (ExpandConstant('{param:TASKS|*}') <> '*') or (ExpandConstant('{param:MERGETASKS|*}') <> '*');
end;

// "Start with Windows", after the files are in place.
//   A first install turns it on when the task is ticked.
//   An update with the wizard does what the Tasks page ends with (it started from the current state).
//   A silent update leaves it as it is, unless /TASKS or /MERGETASKS asks for it: it never turns it
//   off, and never turns it back on because it was ticked at an earlier install.
procedure ApplyStartWithWindows();
var
  App: String;
  Want, Have: Boolean;
begin
  App := ExpandConstant('{app}');
  Have := RunValuePointsAt(App);
  Want := WizardIsTaskSelected('startwithwindows');
  Log(Format('Start with Windows: wanted %d, is %d, update %d, silent %d', [Ord(Want), Ord(Have), Ord(IsUpdate), Ord(WizardSilent)]));
  if IsUpdate and WizardSilent and not (Want and TasksOnCommandLine()) then
    Exit;
  if Want and not Have then
    RegWriteStringValue(HKCU, RunKey, RunValue, '"' + App + '\{#MyAppExeName}" --no-browser')
  else if Have and not Want then
    RegDeleteValue(HKCU, RunKey, RunValue);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
    ApplyStartWithWindows();
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Stopped: Boolean;
begin
  // Also checked here, because a silent install (/DIR=...) never shows the folder page.
  Result := FolderProblem(WizardDirValue);
  if Result <> '' then
    Exit;
  IsUpdate := FileExists(AddBackslash(WizardDirValue) + '{#MyAppExeName}');
  if not StopRunningCopy(WizardDirValue, Stopped) then
    Result := '{#MyAppName} is still running and could not be stopped.' + #13#10#13#10 +
      'Right-click its icon in the notification area (near the clock), choose Exit, and run Setup again.';
  if Stopped then
    WasRunning := True;
end;

function RestartAfterSilentUpdate(): Boolean;
begin
  Result := WasRunning and WizardSilent;
end;

// Setup's own /NOICONS switch is only honoured when the Start Menu folder page is shown; this wizard
// has no such page, so the switch is read here: with /NOICONS no Start Menu folder is created.
function WantStartMenuIcons(): Boolean;
var
  I: Integer;
begin
  Result := True;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/NOICONS') = 0 then
      Result := False;
end;

// ---------------------------------------------------------------------------------------------
// Uninstall
// ---------------------------------------------------------------------------------------------

function InitializeUninstall(): Boolean;
begin
  Result := not InsidePackage();
  if not Result then
    SuppressibleMsgBox('The uninstaller can''t run from inside another app''s terminal, such as the Claude desktop app''s Code tab: ' +
      'Windows would keep the entry in Settings > Apps after the files are gone.' + #13#10#13#10 +
      'Uninstall from Settings > Apps or the Start menu instead.', mbError, MB_OK, IDOK);
end;

// The folder the app keeps its data in: ABM_DATA_DIR when set, otherwise %LOCALAPPDATA%\AIBucketMonitor.
function DataFolder(): String;
begin
  Result := GetEnv('ABM_DATA_DIR');
  if Result = '' then
    Result := ExpandConstant('{localappdata}\AIBucketMonitor');
end;

// Only ever offer to delete a folder that looks like this app's own data folder: it has the
// database, or both of the folders the app creates. A shared folder that merely has a "logs"
// folder (ABM_DATA_DIR can point anywhere) is never offered for deletion.
function LooksLikeDataFolder(const Dir: String): Boolean;
begin
  Result := (Length(Dir) > 3) and DirExists(Dir) and
    (FileExists(Dir + '\monitor.db') or (DirExists(Dir + '\runtime') and DirExists(Dir + '\logs')));
end;

procedure DeleteSubfolder(const Dir, Name: String);
var
  Path: String;
begin
  Path := AddBackslash(Dir) + Name;
  if DirExists(Path) then
    Log(Format('Deleting %s: %d', [Path, Ord(DelTree(Path, True, True, True))]))
  else
    Log(Format('Not there: %s', [Path]));
end;

// Deletes what the app creates in its own data folder (%LOCALAPPDATA%\AIBucketMonitor), then the
// folder itself if that left it empty. A folder chosen with ABM_DATA_DIR is never deleted (see below).
procedure DeleteAppData(const Dir: String);
begin
  DelTree(Dir + '\monitor.db*', False, True, False);
  DelTree(Dir + '\setup-code.txt', False, True, False);
  // Scratch copies of the database left by an integrity check that was cut short.
  DelTree(Dir + '\.db-check-*', False, True, True);
  DeleteSubfolder(Dir, 'runtime');
  DeleteSubfolder(Dir, 'logs');
  DeleteSubfolder(Dir, 'backups');
  DeleteSubfolder(Dir, 'claude');
  DeleteSubfolder(Dir, 'gemini');
  DeleteSubfolder(Dir, 'grok');
  DeleteSubfolder(Dir, 'wifi');
  DeleteSubfolder(Dir, 'demo');
  DeleteSubfolder(Dir, 'dev');
  RemoveDir(Dir);
end;

// The Run entry is removed only if it points into this program folder.
procedure RemoveStartWithWindows();
begin
  if RunValuePointsAt(ExpandConstant('{app}')) then
    RegDeleteValue(HKCU, RunKey, RunValue);
end;

// The uninstaller leaves the program folder behind, and still reports success, when Setup didn't
// create it (a folder left by an earlier uninstall) or when a running program has it as its working
// folder. rmdir only removes an empty folder; the second try outlives a program that is about to exit.
procedure RemoveProgramFolder();
var
  Dir: String;
  Code: Integer;
begin
  Dir := ExpandConstant('{app}');
  if not DirExists(Dir) or FolderHasFiles(Dir) or RemoveDir(Dir) then
    Exit;
  Log('The program folder is in use; trying again for half a minute: ' + Dir);
  Exec(ExpandConstant('{cmd}'),
    '/d /c "for /l %i in (1,1,6) do (ping -n 6 127.0.0.1 >nul & rmdir "' + Dir + '" 2>nul & if not exist "' + Dir + '" exit)"',
    ExpandConstant('{sys}'), SW_HIDE, ewNoWait, Code);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Dir: String;
  DeleteIt: Boolean;
  Stopped: Boolean;
begin
  // Here, after "Are you sure?", so answering No leaves the app running. Nothing has been removed yet.
  if CurUninstallStep = usAppMutexCheck then
    if not StopRunningCopy(ExpandConstant('{app}'), Stopped) then
    begin
      SuppressibleMsgBox('{#MyAppName} is still running and could not be stopped.' + #13#10#13#10 +
        'Right-click its icon in the notification area (near the clock), choose Exit, and run the uninstaller again.',
        mbError, MB_OK, IDOK);
      Abort;
    end;

  if CurUninstallStep = usUninstall then
    RemoveStartWithWindows();

  if CurUninstallStep = usPostUninstall then
  begin
    RemoveProgramFolder();
    Dir := DataFolder();
    // A data folder the user chose (ABM_DATA_DIR) may hold their own folders next to the app's, with
    // names like "logs" or "backups", so it is never deleted here: the user deletes it themselves.
    if GetEnv('ABM_DATA_DIR') <> '' then
    begin
      Log('ABM_DATA_DIR is set; the data folder is kept: ' + Dir);
      if LooksLikeDataFolder(Dir) and not UninstallSilent() then
        MsgBox('Your AI Bucket Monitor data was kept, because it is in a folder you chose (ABM_DATA_DIR):' + #13#10#13#10 +
          Dir + #13#10#13#10 + 'Delete it yourself if you no longer need it.', mbInformation, MB_OK);
      Exit;
    end;
    if LooksLikeDataFolder(Dir) then
    begin
      // The default is to keep the data. Silent uninstalls keep it unless /DELETEDATA=1 is given.
      if UninstallSilent() then
        DeleteIt := ExpandConstant('{param:DELETEDATA|0}') = '1'
      else
        DeleteIt := MsgBox('Also delete your AI Bucket Monitor data?' + #13#10#13#10 +
          Dir + #13#10#13#10 +
          'This is your usage history, settings and sign-in. It cannot be recovered. ' +
          'Choose No to keep it (for example, to reinstall later).',
          mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES;
      if DeleteIt then
        DeleteAppData(Dir);
    end;
  end;
end;
