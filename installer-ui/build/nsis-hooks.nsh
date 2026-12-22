; 替换 electron-builder 默认的「应用是否在运行」检查。
;
; 默认实现（allowOnlyOneInstallerInstance.nsh 的 _CHECK_APP_RUNNING）会用 PowerShell
; 数一遍「可执行文件路径以 $INSTDIR 开头的进程」，一旦数到就 NSIS 自己杀两轮，
; 杀不掉就弹「WuyouInstaller 无法关闭。请手动关闭它，然后单击重试以继续」并 Quit。
;
; 这个检查在覆盖安装时非常容易误判：旧外壳的进程还没退干净、或者 $INSTDIR 取值不对，
; 都会数到自己人，于是安装直接卡死在一个和用户无关的框上（实测覆盖安装 1.0.2 → 1.0.3
; 必现）。外壳本身只是安装器，没有需要保护的用户数据，直接按进程名杀掉再继续即可。

!macro customCheckAppRunning
  ; 旧外壳（按固定 exe 名）
  nsExec::Exec 'taskkill /F /IM WuyouInstaller.exe'
  Pop $0
  ; 可能还挂着的主程序：一并收掉，避免下一步静默安装卸不掉旧文件
  nsExec::Exec 'taskkill /F /IM WuyouBeike.exe'
  Pop $0
  ; 给退出留一点时间，让文件句柄释放
  Sleep 800
!macroend

; 覆盖安装时，NSIS 默认会先跑一遍旧版卸载程序。实测在装了安全软件的机器上，旧卸载器
; 会返回退出码 2、什么也删不掉，安装于是弹「Failed to uninstall old application files.
; Please try running the installer again.: 2」并中断——这就是用户反复看到的那个框。
; 安装节在跑旧卸载器之前只认「卸载登记」这一条线索，所以这里先把它摘掉：没有登记，
; 就当作没装过旧版，直接覆盖写入。用户数据和主程序都不受影响。
!macro customInit
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
!macroend
