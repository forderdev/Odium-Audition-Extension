@echo off
REM ============================================================
REM  Odium Audition Plugin - CEP debug modunu acar.
REM  Imzasiz uzantilarin yuklenmesine izin verir.
REM  Cift tikla, sonra Audition'i TAMAMEN kapatip yeniden ac.
REM  (Yonetici gerekmez; sadece HKCU yazar.)
REM ============================================================
echo CEP PlayerDebugMode aciliyor (CSXS 7-15)...

for %%V in (7 8 9 10 11 12 13 14 15) do (
  reg add "HKCU\Software\Adobe\CSXS.%%V" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul 2>&1
  reg add "HKCU\Software\Adobe\CSXS.%%V" /v LogLevel /t REG_SZ /d 1 /f >nul 2>&1
)

echo.
echo Bitti. Simdi Audition'i tamamen kapatip yeniden acin.
echo Sonra: Window ^> Extensions ^> Odium Audition Plugin
echo.
pause
