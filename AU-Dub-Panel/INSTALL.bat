@echo off
setlocal EnableExtensions
title Odium Audition Plugin - Kurulum
echo ===================================================
echo    Odium Audition Plugin - Kurulum (gelistirici)
echo    Kullanicilara dist\OdiumAuditionPluginSetup.exe gonderin.
echo ===================================================
echo.

set "SRC=%~dp0"
set "EXT=%APPDATA%\Adobe\CEP\extensions"
set "DEST=%EXT%\OdiumAuditionPlugin"
set "OLD=%EXT%\AU-Dub-Panel"

if not exist "%SRC%CSXS\manifest.xml" (
  echo HATA: INSTALL.bat uzanti klasorunun KOKUNDE calismali.
  pause
  exit /b 1
)

if exist "%OLD%" (
  echo Eski AU-Dub-Panel kurulumu bulundu, kaldiriliyor...
  if exist "%OLD%\tools\ffmpeg.exe" if not exist "%DEST%\tools\ffmpeg.exe" (
    mkdir "%DEST%\tools" >nul 2>&1
    copy /Y "%OLD%\tools\ffmpeg.exe" "%DEST%\tools\ffmpeg.exe" >nul
  )
  rmdir /S /Q "%OLD%"
)

echo Dosyalar kopyalaniyor: %DEST%
robocopy "%SRC%CSXS"   "%DEST%\CSXS"   /E /PURGE /NFL /NDL /NJH /NJS /NP >nul
robocopy "%SRC%client" "%DEST%\client" /E /PURGE /NFL /NDL /NJH /NJS /NP >nul
robocopy "%SRC%jsx"    "%DEST%\jsx"    /E /PURGE /NFL /NDL /NJH /NJS /NP >nul
if not exist "%DEST%\tools" mkdir "%DEST%\tools"
copy /Y "%SRC%tools\Install-FFmpeg.ps1" "%DEST%\tools\" >nul

echo CEP debug modu aciliyor (imzasiz uzanti izni)...
for %%V in (9 10 11 12 13 14 15 16) do (
  reg add "HKCU\Software\Adobe\CSXS.%%V" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul 2>&1
)

if exist "%DEST%\tools\ffmpeg.exe" (
  echo FFmpeg hazir.
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%DEST%\tools\Install-FFmpeg.ps1" -Dest "%DEST%\tools"
)

echo.
echo ---------------------------------------------------
echo  KURULUM TAMAM.
echo  1) Audition'i TAMAMEN kapat ve yeniden ac.
echo  2) Window ^> Extensions ^> Odium Audition Plugin
echo ---------------------------------------------------
pause
