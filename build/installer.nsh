; 无忧备课 · 录课 的 NSIS 定制。
; 录课只是「无忧备课通」的一件工具，桌面版备课通以后会单独出包，所以安装位置
; 统一收进 WuyouBeike 根目录下的子目录，给未来的备课通主程序留出同级位置：
;   C:\Program Files\WuyouBeike\Recorder   ← 录课（本包）
;   C:\Program Files\WuyouBeike\Beike      ← 备课通桌面版（将来）
; 只改默认目录，不改 productName / appId：productName 决定 exe 名与更新包命名，
; appId 决定卸载注册表 GUID，两者一动，已在用的客户端就会装出第二份、更新链也断。

!macro customInit
  ; 升级安装沿用原目录：老版本装在 C:\Program Files\WuyouBeike 根下，
  ; 若这里无条件改成子目录，升级会把程序“搬”到新路径，旧目录的 180MB 残留无人清理。
  ${IfNot} ${FileExists} "$INSTDIR\WuyouBeike.exe"
    ${If} ${RunningX64}
      StrCpy $INSTDIR "$PROGRAMFILES64\WuyouBeike\Recorder"
    ${Else}
      StrCpy $INSTDIR "$PROGRAMFILES\WuyouBeike\Recorder"
    ${EndIf}
  ${EndIf}
!macroend

; 快捷方式从「无忧备课」改名为「无忧备课 · 录课」（录课只是备课通的一件工具，名字要带功能名）。
; 升级安装时旧名的 .lnk 不会被 NSIS 自动清掉，会与新名并存成两个图标，这里顺手删掉旧的。
!macro customInstall
  Delete "$DESKTOP\无忧备课.lnk"
  Delete "$SMPROGRAMS\无忧备课.lnk"
  Delete "$SMPROGRAMS\无忧备课\无忧备课.lnk"
!macroend
