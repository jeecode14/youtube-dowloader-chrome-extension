@echo off
rem Started by Chrome. Nothing here may print to the screen: stdout belongs to
rem the native messaging protocol.
setlocal DisableDelayedExpansion
for %%I in ("%~dp0..") do set "YTD_ROOT=%%~fI"
set "DENO_DIR=%YTD_ROOT%\deno-cache"
set "DENO_NO_UPDATE_CHECK=1"
set "NO_COLOR=1"
"%YTD_ROOT%\bin\deno.exe" run --quiet --no-prompt --no-config --no-lock --no-remote --no-npm "--allow-read=%YTD_ROOT%" "--allow-write=%YTD_ROOT%" "--allow-run=%YTD_ROOT%\bin\yt-dlp.exe,%SystemRoot%\System32\taskkill.exe,%SystemRoot%\explorer.exe" "--allow-env=YTD_ROOT,SystemRoot" "%~dp0host.ts" 2>nul
