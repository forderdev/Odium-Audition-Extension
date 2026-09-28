@echo off
setlocal EnableExtensions
title Odium Audition Plugin - Kaldir
set "EXT=%APPDATA%\Adobe\CEP\extensions"
for %%D in ("%EXT%\OdiumAuditionPlugin" "%EXT%\AU-Dub-Panel") do (
  if exist %%D (
    rmdir /S /Q %%D
    echo Silindi: %%~D
  )
)
echo Audition'i yeniden baslat.
echo.
pause
