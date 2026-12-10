; 无忧备课 · 录课 的 NSIS 定制。
; 录课只是「无忧备课通」的一件工具，桌面版备课通以后会单独出包，所以安装位置
; 统一收进 WuyouBeike 根目录下的子目录，给未来的备课通主程序留出同级位置：
;   C:\Program Files\WuyouBeike\Recorder   ← 录课（本包）
;   C:\Program Files\WuyouBeike\Beike      ← 备课通桌面版（将来）
; 只改默认目录，不改 productName / appId：productName 决定 exe 名与更新包命名，
; appId 决定卸载注册表 GUID，两者一动，已在用的客户端就会装出第二份、更新链也断。

!macro customInit
  ; 默认目录无条件指向新路径。2.6.7 时这里带了一个「$INSTDIR\WuyouBeike.exe 存在就沿用
  ; 旧目录」的判断，结果老机器升级永远回到 C:\Program Files\WuyouBeike，用户看不到新路径。
  ; 现在直接覆盖注册表还原出来的旧路径：安装节的 uninstallOldVersion 会先跑旧卸载程序
  ; 把旧目录清干净，再装进新目录，等于升级时顺手搬家；工程数据在 %APPDATA%\WuyouBeike，
  ; 卸载程序不碰它，录像和工程都还在。
  ${If} ${RunningX64}
    StrCpy $INSTDIR "$PROGRAMFILES64\WuyouBeike\Recorder"
  ${Else}
    StrCpy $INSTDIR "$PROGRAMFILES\WuyouBeike\Recorder"
  ${EndIf}
!macroend

; 快捷方式从「无忧备课」改名为「无忧备课 · 录课」（录课只是备课通的一件工具，名字要带功能名）。
; 旧卸载程序会按自己的清单删旧 .lnk，但万一它没跑到（换了安装模式、旧目录已手删），
; 这里再兜一次，避免桌面同时躺着「无忧备课」和「无忧备课 · 录课」两个图标。
!macro customInstall
  Delete "$DESKTOP\无忧备课.lnk"
  Delete "$SMPROGRAMS\无忧备课.lnk"
  Delete "$SMPROGRAMS\无忧备课\无忧备课.lnk"
  RMDir "$SMPROGRAMS\无忧备课"
!macroend
