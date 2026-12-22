@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 goto missing
node -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exitCode = process.arch === 'x64' && (major > 25 || (major === 25 && minor >= 5)) ? 0 : 1"
if errorlevel 1 goto missing
if not exist "node_modules\resedit\package.json" (
  call npm.cmd install --no-audit --no-fund
  if errorlevel 1 goto failed
)
call npm.cmd run package:win
if errorlevel 1 goto failed
echo Output: "%CD%\release"
if /i not "%~1"=="--no-pause" pause
exit /b 0
:missing
echo Packaging requires Node.js x64 25.5 or higher.
:failed
echo Packaging failed.
if /i not "%~1"=="--no-pause" pause
exit /b 1
