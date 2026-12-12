; v6.9.37 · 安装器自定义钩子
; ------------------------------------------------------------------
; 目标：应用内点「立即安装」时，用户不需要先手动退出应用，也不需要先关浏览器。
;
; 1) customInit（.onInit，早于 CHECK_APP_RUNNING 与 uninstallOldVersion）：
;    - 后端在拉起安装包前会写 %APPDATA%\CinemaVault\updates\auto-install.txt，
;      内容=当前安装目录。读到就：$INSTDIR=该目录 + SetSilent silent，
;      于是整个安装静默完成，装回原位置，不弹安装向导。
;    - 清掉占用 <安装目录>\CinemaVault-Cache 的 msedge（user-browser 的 Playwright
;      子进程）。它们不关掉，卸载旧版本时会因为文件被占用返回错误 2，安装失败。
;      只匹配命令行里含该缓存目录的进程，不碰用户自己的 Edge。
; 2) customInstall（文件安装完成后）：
;    - 静默模式下把应用重新拉起来（安装器的 finish 页在静默时不会出现）。
;
; 旧版本（没有写 auto-install.txt 的后端）启动同一安装包时，这里读不到请求文件，
; 保持普通向导流程，行为与以前一致。

!macro customInit
  IfFileExists "$APPDATA\CinemaVault\updates\auto-install.txt" 0 cvInitNoRequest
    ClearErrors
    FileOpen $0 "$APPDATA\CinemaVault\updates\auto-install.txt" r
    IfErrors cvInitNoRequest
    FileRead $0 $1
    FileClose $0
    Delete "$APPDATA\CinemaVault\updates\auto-install.txt"
    ${If} $1 != ""
      StrCpy $INSTDIR $1
      SetSilent silent
    ${EndIf}
  cvInitNoRequest:

  ; 生成一个临时 PS1 再执行，避免把长命令拼在 nsExec 命令行里（引号地狱）
  InitPluginsDir
  FileOpen $0 "$PLUGINSDIR\cv-clean.ps1" w
  FileWrite $0 `$$root = "$INSTDIR\CinemaVault-Cache"$\r$\n`
  FileWrite $0 `if (Test-Path -LiteralPath $$root) {$\r$\n`
  FileWrite $0 `  Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $$_.CommandLine -and $$_.CommandLine.Contains($$root) } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }$\r$\n`
  FileWrite $0 `}$\r$\n`
  FileClose $0
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "$PLUGINSDIR\cv-clean.ps1"'
  Pop $0
!macroend

!macro customInstall
  IfSilent 0 cvInstallNoRelaunch
    Sleep 800
    Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  cvInstallNoRelaunch:
!macroend