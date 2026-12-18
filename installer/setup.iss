; VLESS Chromium — all-in-one Windows installer (no admin rights required).
; Installs the native host, unpacked extension, and RU geo databases into
; %LOCALAPPDATA%\vless-chromium, registers Native Messaging for all Chromium
; browsers, copies the extension folder path to the clipboard, and opens it.

#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif
#ifndef HostExe
  #define HostExe "..\dist\vless-chromium-host-windows-amd64.exe"
#endif
#ifndef GeoDir
  #define GeoDir ""
#endif

[Setup]
AppId={{9B7C5E8A-4D2F-4F91-B83E-1C6A9E2F5014}
AppName=VLESS Chromium
AppVersion={#AppVersion}
AppVerName=VLESS Chromium {#AppVersion}
AppPublisher=ztpk
AppPublisherURL=https://github.com/ztpk/vless_chromium
AppSupportURL=https://github.com/ztpk/vless_chromium/issues
DefaultDirName={localappdata}\vless-chromium
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=VLESS-Chromium-Setup
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\vless-chromium-host.exe
UninstallDisplayName=VLESS Chromium
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ShowLanguageDialog=auto

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
russian.OpenExtFolder=Открыть папку с расширением (перетащите её в браузер)
english.OpenExtFolder=Open extension folder (drag and drop it into your browser)
russian.FinishedInstructions=Готово! Помощник установлен и настроен.%n%nОсталось добавить расширение в браузер (10 секунд):%n1. Откройте browser://extensions (Яндекс) или chrome://extensions (Chrome / Edge / Brave).%n2. Включите «Режим разработчика» справа сверху.%n3. Перетащите папку «extension» из открывшегося окна прямо в браузер (путь к папке уже скопирован в буфер обмена).%n%nЕсли это обновление — просто перезапустите браузер.
english.FinishedInstructions=Done! The helper is installed and registered.%n%nOne last step to add the extension to your browser (10 seconds):%n1. Open chrome://extensions (or browser://extensions in Yandex).%n2. Turn on "Developer mode" in the top-right corner.%n3. Drag the "extension" folder from the window that opens into the browser (its path is also copied to your clipboard).%n%nIf you are updating an existing install, simply restart your browser.

[Files]
Source: "{#HostExe}"; DestDir: "{app}"; DestName: "vless-chromium-host.exe"; Flags: ignoreversion
Source: "..\extension\*"; DestDir: "{app}\extension"; Flags: ignoreversion recursesubdirs createallsubdirs
#if GeoDir != ""
Source: "{#GeoDir}\geoip.dat"; DestDir: "{app}\assets"; Flags: onlyifdoesntexist
Source: "{#GeoDir}\geosite.dat"; DestDir: "{app}\assets"; Flags: onlyifdoesntexist
#endif

[Run]
Filename: "{app}\vless-chromium-host.exe"; Parameters: "install --no-copy"; Flags: runhidden waituntilterminated
Filename: "{win}\explorer.exe"; Parameters: "/select,""{app}\extension"""; Description: "{cm:OpenExtFolder}"; Flags: postinstall nowait skipifsilent

[UninstallRun]
Filename: "{app}\vless-chromium-host.exe"; Parameters: "uninstall"; Flags: runhidden waituntilterminated; RunOnceId: "UnregisterVlessChromiumHost"

[UninstallDelete]
Type: files; Name: "{app}\vless-chromium-host.exe.old"
Type: files; Name: "{app}\com.ztpk.vless_chromium.json"
Type: filesandordirs; Name: "{app}\assets"

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  HostPath, OldPath: String;
begin
  Result := '';
  HostPath := ExpandConstant('{app}\vless-chromium-host.exe');
  OldPath := HostPath + '.old';
  if FileExists(OldPath) then
    DeleteFile(OldPath);
  // Windows lets us rename a running executable so upgrades succeed without
  // closing the browser or asking for a reboot.
  if FileExists(HostPath) then
    RenameFile(HostPath, OldPath);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ExtDir: String;
  ResultCode: Integer;
begin
  if CurStep = ssPostInstall then
  begin
    ExtDir := ExpandConstant('{app}\extension');
    Exec(
      ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      '-NoProfile -WindowStyle Hidden -Command "Set-Clipboard -Value ''' + ExtDir + '''"',
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode
    );
  end;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = wpFinished then
  begin
    WizardForm.FinishedLabel.Caption := ExpandConstant('{cm:FinishedInstructions}');
    WizardForm.FinishedLabel.Height := ScaleY(150);
    WizardForm.RunList.Top := WizardForm.FinishedLabel.Top + WizardForm.FinishedLabel.Height + ScaleY(8);
  end;
end;
