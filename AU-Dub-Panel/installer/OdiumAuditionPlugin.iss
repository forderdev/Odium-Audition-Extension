; ============================================================
;  Odium Audition Plugin  /  Inno Setup kurulum betiği
;
;  DERLEME:
;    "C:\Program Files\Inno Setup 7\ISCC.exe" installer\OdiumAuditionPlugin.iss
;    Çıktı: dist\OdiumAuditionPluginSetup.exe  (kullanıcılara SADECE bu exe gönderilir)
;
;  Ne yapar:
;   - Eklentiyi %APPDATA%\Adobe\CEP\extensions\OdiumAuditionPlugin altına kurar
;     (yönetici izni gerekmez).
;   - Eski "AU-Dub-Panel" kurulumunu kaldırır; içindeki ffmpeg.exe'yi taşır
;     (tekrar indirmeye gerek kalmaz).
;   - CEP debug modunu açar (imzasız uzantı izni).
;   - FFmpeg yoksa indirir.
;  Sürüm çıkarırken AppVersion'ı, CSXS\manifest.xml'i ve version.json'u birlikte güncelle.
; ============================================================

#define AppName "Odium Audition Plugin"
#define AppVersion "2.0"
#define Publisher "Odium Stüdyo"
#define ExtFolder "OdiumAuditionPlugin"
#define LegacyFolder "AU-Dub-Panel"

[Setup]
; v1.x ile aynı AppId: güncelleme eski kaydın yerine geçer.
AppId={{B7E2B6A1-0D2C-4E8A-9F3A-AUDUBPANEL01}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#Publisher}
AppPublisherURL=https://odiumtr.com/
DefaultDirName={userappdata}\Adobe\CEP\extensions\{#ExtFolder}
UsePreviousAppDir=no
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename=OdiumAuditionPluginSetup
SetupIconFile=odium.ico
UninstallDisplayIcon={app}\client\odium.ico
UninstallDisplayName={#AppName}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupLogging=yes

[Languages]
Name: "tr"; MessagesFile: "compiler:Languages\Turkish.isl"

[Files]
Source: "..\CSXS\*";   DestDir: "{app}\CSXS";   Flags: recursesubdirs createallsubdirs ignoreversion
Source: "..\client\*"; DestDir: "{app}\client"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "..\jsx\*";    DestDir: "{app}\jsx";    Flags: recursesubdirs createallsubdirs ignoreversion
Source: "..\tools\Install-FFmpeg.ps1"; DestDir: "{app}\tools"; Flags: ignoreversion
Source: "odium.ico"; DestDir: "{app}\client"; Flags: ignoreversion

[InstallDelete]
; Eski sürümün artık kullanılmayan dosyaları (panel yeniden yazıldı)
Type: filesandordirs; Name: "{app}\client"
Type: filesandordirs; Name: "{app}\jsx"

[Registry]
; CEP debug modu (imzasız uzantı yükleme izni) - desteklenen CSXS sürümleri
Root: HKCU; Subkey: "Software\Adobe\CSXS.9";  ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Adobe\CSXS.10"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Adobe\CSXS.11"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Adobe\CSXS.12"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Adobe\CSXS.13"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Adobe\CSXS.14"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Adobe\CSXS.15"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Adobe\CSXS.16"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"; Flags: uninsdeletevalue

[Run]
; FFmpeg: eski kurulumdan taşındıysa betik bunu görür ve indirmez.
Filename: "powershell.exe"; \
  Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\tools\Install-FFmpeg.ps1"" -Dest ""{app}\tools"""; \
  StatusMsg: "FFmpeg hazırlanıyor (ilk kurulumda birkaç dakika sürebilir)..."; \
  Flags: runhidden waituntilterminated

[UninstallDelete]
Type: filesandordirs; Name: "{app}\tools"

[Messages]
tr.WelcomeLabel2=Bu sihirbaz [name] eklentisini Adobe Audition için kuracak.%n%nKurulumdan önce Audition açıksa, kurulum bitince Audition'ı tamamen kapatıp yeniden aç.
tr.FinishedLabel=Kurulum tamam.%n%n1) Audition'ı tamamen kapatıp yeniden aç.%n2) Window > Extensions > Odium Audition Plugin%n%nEski sürümden geliyorsan ve Audition'da "Unable to load 'AU Dub Panel'" yazan boş bir pencere görürsen, o pencereyi kapatman yeterli.

[Code]
// Eski "AU-Dub-Panel" kurulumu: ffmpeg.exe'yi yeni klasöre taşı, sonra eski klasörü sil.
// (Aynı anda iki sürüm yüklü kalırsa Audition'da iki panel görünür.)
procedure MigrateLegacyInstall();
var
  LegacyDir, LegacyFfmpeg, NewTools: String;
begin
  LegacyDir := ExpandConstant('{userappdata}\Adobe\CEP\extensions\{#LegacyFolder}');
  if not DirExists(LegacyDir) then Exit;
  LegacyFfmpeg := LegacyDir + '\tools\ffmpeg.exe';
  NewTools := ExpandConstant('{app}\tools');
  if FileExists(LegacyFfmpeg) and not FileExists(NewTools + '\ffmpeg.exe') then
  begin
    ForceDirectories(NewTools);
    if FileCopy(LegacyFfmpeg, NewTools + '\ffmpeg.exe', False) then
      Log('Eski kurulumdaki ffmpeg.exe taşındı.');
  end;
  if DelTree(LegacyDir, True, True, True) then
    Log('Eski AU-Dub-Panel kurulumu kaldırıldı: ' + LegacyDir)
  else
    Log('Eski kurulum tamamen silinemedi: ' + LegacyDir);
end;

function IsAuditionRunning(): Boolean;
var
  ResultCode: Integer;
begin
  Result := Exec(ExpandConstant('{cmd}'),
    '/C tasklist /FI "IMAGENAME eq Adobe Audition.exe" /NH | find /I "Adobe Audition.exe" >NUL',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0);
end;

// Audition açıkken panel dosyaları kullanımda olabilir; eski sürümün klasörü silinemez ve
// yeni panel ancak Audition yeniden açılınca yüklenir. Sessiz kurulumda sorulmaz.
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if WizardSilent then Exit;
  while IsAuditionRunning() do
  begin
    if MsgBox('Adobe Audition açık.' + #13#10#13#10 +
      'Çalışmanı kaydedip Audition''ı kapat, sonra "Yeniden Dene"ye bas.',
      mbError, MB_RETRYCANCEL) = IDCANCEL then
    begin
      Result := 'Audition açıkken kurulum tamamlanamaz. Audition''ı kapatıp kurulumu yeniden çalıştır.';
      Exit;
    end;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then MigrateLegacyInstall();
end;
