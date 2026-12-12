; v6.9.38 · 安装器自定义钩子
; ------------------------------------------------------------------
; 目标：应用内点「立即安装」时，用户不需要先手动退出应用，也不需要先关浏览器；
; 并且安装过程 **不能删掉海报/登录缓存**（6.9.37 的教训：缓存根在安装目录里，
; 旧卸载器会把整个 $INSTDIR 删掉，3GB 海报缓存随安装一起没了）。
;
; customInit（.onInit，早于 CHECK_APP_RUNNING 与 uninstallOldVersion）：
;   1) 读后端写的 auto-install.txt（内容=安装目录）→ $INSTDIR=原目录 + 静默安装；
;   2) 清掉过期的 quit-for-install.json（否则装完自动拉起的应用会立刻又退出）；
;   3) taskkill CinemaVault.exe + 关掉命令行含 <安装目录>\CinemaVault-Cache 的 msedge
;      （只动本应用拉起的浏览器），为下一步腾出文件锁；
;   4) 把 CinemaVault-Cache 改名到安装目录同级（同盘 rename，秒完成）——
;      旧卸载器随后删 $INSTDIR 时就碰不到缓存；装完在 customInstall 里改回来。
;
; customInstall（文件安装完成后）：
;   1) 把暂存的 CinemaVault-Cache.preserve 改回 $INSTDIR\CinemaVault-Cache；
;   2) 静默模式下起一个 PowerShell 小助手，等安装器进程退出后再启动应用
;      （不能在安装器还活着时 Exec：会与文件收尾抢锁，而且旧退出信号可能还没清）。
;
; 旧版本后端（不写 auto-install.txt）启动同一安装包时保持普通向导流程；
; 但缓存暂存/恢复和浏览器清理仍然生效，不会因为文件被占用而安装失败。

!ifndef BUILD_UNINSTALLER
Var cvAutoInstall
!endif

!macro customInit
  ; 自己记一个标记：SetSilent 之后 IfSilent 在部分 NSIS 版本/静默切换路径上
  ; 表现不稳定，用显式变量最可靠。
  StrCpy $cvAutoInstall "0"
  IfFileExists "$APPDATA\CinemaVault\updates\auto-install.txt" 0 cvInitNoRequest
    ClearErrors
    FileOpen $0 "$APPDATA\CinemaVault\updates\auto-install.txt" r
    IfErrors cvInitNoRequest
    FileRead $0 $1
    FileClose $0
    Delete "$APPDATA\CinemaVault\updates\auto-install.txt"
    ${If} $1 != ""
      StrCpy $INSTDIR $1
      StrCpy $cvAutoInstall "1"
      SetSilent silent
    ${EndIf}
  cvInitNoRequest:

  ; 旧的一次性退出信号：留着会让装完自动拉起的应用立刻退出
  Delete "$APPDATA\CinemaVault\updates\quit-for-install.json"

  ; 先关应用（安装器的 CHECK_APP_RUNNING 也会关，但这里要先关掉才能安全改名缓存）
  nsExec::ExecToLog 'taskkill /F /IM CinemaVault.exe'
  Pop $0
  Sleep 1500

  ; 关掉占用缓存 profile 的 msedge（只匹配命令行含缓存根目录的进程）
  InitPluginsDir
  FileOpen $0 "$PLUGINSDIR\cv-clean.ps1" w
  FileWrite $0 `$$root = "$INSTDIR\CinemaVault-Cache"$\r$\n`
  FileWrite $0 `if (Test-Path -LiteralPath $$root) {$\r$\n`
  FileWrite $0 `  Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $$_.CommandLine -and $$_.CommandLine.Contains($$root) } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }$\r$\n`
  FileWrite $0 `}$\r$\n`
  FileClose $0
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "$PLUGINSDIR\cv-clean.ps1"'
  Pop $0
  Sleep 800

  ; 缓存暂存到安装目录同级：旧卸载器删 $INSTDIR 时就不会连缓存一起删
  ${If} ${FileExists} "$INSTDIR\CinemaVault-Cache"
    ${IfNot} ${FileExists} "$INSTDIR\..\CinemaVault-Cache.preserve"
      Rename "$INSTDIR\CinemaVault-Cache" "$INSTDIR\..\CinemaVault-Cache.preserve"
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstall
  ; 缓存改回安装目录（应用启动时 CACHE_ROOT 仍指向这里）
  ${If} ${FileExists} "$INSTDIR\..\CinemaVault-Cache.preserve"
    ${IfNot} ${FileExists} "$INSTDIR\CinemaVault-Cache"
      Rename "$INSTDIR\..\CinemaVault-Cache.preserve" "$INSTDIR\CinemaVault-Cache"
    ${EndIf}
  ${EndIf}

  StrCmp $cvAutoInstall "1" 0 cvInstallNoRelaunch
    ; 静默安装不会显示 finish 页，需要自己拉起应用。
    ; 关键：不能直接用 Exec/ExecShell —— 安装器通常在一个 Job Object 里，
    ; 它退出时会把子进程一起结束（实测：应用启动完成后又被杀）。
    ; 这里通过 WMI 的 Win32_Process.Create 让 **WMI 服务** 创建进程，
    ; 新进程不属于安装器的 Job，安装器退出后仍然存活。
    nsExec::ExecToLog 'taskkill /F /IM CinemaVault.exe'
    Pop $0
    Sleep 800
    Delete "$APPDATA\CinemaVault\updates\quit-for-install.json"
    FileOpen $0 "$APPDATA\CinemaVault\updates\cv-launch.ps1" w
    FileWrite $0 `$$exe = "$INSTDIR\${APP_EXECUTABLE_FILENAME}"$\r$\n`
    FileWrite $0 `$$cmd = '"' + $$exe + '"'$\r$\n`
    FileWrite $0 `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $$cmd } | Out-Null$\r$\n`
    FileWrite $0 `Remove-Item $$PSCommandPath -Force -ErrorAction SilentlyContinue$\r$\n`
    FileClose $0
    nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "$APPDATA\CinemaVault\updates\cv-launch.ps1"'
    Pop $0
  cvInstallNoRelaunch:
!macroend