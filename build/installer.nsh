; 无忧录课 的 NSIS 定制。
; 录课只是「无忧备课通」的一件工具，桌面版备课通以后会单独出包，所以安装位置
; 统一收进 WuyouBeike 根目录下的子目录，给未来的备课通主程序留出同级位置：
;   C:\Program Files\WuyouBeike\Recorder   ← 录课（本包）
;   C:\Program Files\WuyouBeike\Beike      ← 备课通桌面版（将来）
; 只改默认目录，不改 productName / appId：productName 决定 exe 名与更新包命名，
; appId 决定卸载注册表 GUID，两者一动，已在用的客户端就会装出第二份、更新链也断。

; 本文件被 include 在脚本最前面（MUI2 还没进来），所以页面函数一律写在对应宏里，
; 等 electron-builder 在 MUI2 之后 !insertmacro 展开时才定义 —— 那里 StartApp 才存在。
;
; 三个页面（欢迎 / 功能 / 完成）都是逐帧位图动画：每页 7 帧 339×314，页面起来后
; 用 nsDialogs 的定时器每 220ms 换一帧，播完停在最后一帧（不循环，避免文字闪烁）。
;   欢迎：柔光渐亮 + 截图卡浮起
;   功能：六张卡片逐张点亮
;   完成：对勾按描线进度画出 + 一圈扩散波纹

!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!include "WinMessages.nsh"

; 窗口标题和 NSIS 语言文件里的 $(^Name) 一起换成「无忧录课」。
; 不这么做的话，标题栏写的是「WuyouBeike 安装」，安装进度页的副标题是
; 「正在安装 WuyouBeike，请稍候」—— 全是 productName 的英文名。
; Name 指令只喂 $(^Name) 与 $(^Caption) 这类字幕文案，不参与安装目录、exe 名、
; 更新包命名（那些走 APP_FILENAME / PRODUCT_FILENAME），所以可以安全覆盖。
!macro customHeader
  Name "无忧录课"
  ; 窗口左下角那行版本水印，模板 common.nsh:4 写的是 "${PRODUCT_NAME} ${VERSION}"，
  ; 装完看到的还是「WuyouBeike 3.5.20」。这里覆盖成中文名，版本号跟着 VERSION 走。
  BrandingText "无忧录课 ${VERSION}"
!macroend

; 下面这些只服务安装向导的三页动画。electron-builder 生成卸载器时会把同一个脚本再
; include 一遍，并预先定义 BUILD_UNINSTALLER —— 卸载器没有页面，变量没人引用，
; NSIS 就会报 warning 6001，而 electron-builder 把 warning 当错误（warning treated as
; error），构建直接失败。所以整段只在安装器里编译。
!ifndef BUILD_UNINSTALLER

Var wybBmp
Var wybBmpOld
Var wybFrame
; 记录「旧版装错位置的残留目录」，customInit 里探测、customInstall 里清掉
Var wybStaleDir

; 3.5.34：自己接管「安装前先确认旧版没在跑」这一步。
; 原模板逻辑是拿 PowerShell 扫 Win32_Process 的 Path 前缀，$INSTDIR 那一刻要是空的、
; 或者 PowerShell 被策略/安全软件挡住，就会误判成「WyouBeike 无法关闭」：交互安装时
; 弹框卡死，静默安装时按 /SD 直接 Quit —— 表现出来就是「装到一半没了、没有卸载器、
; 卸载登记也没写」。现在改成不查进程表：试着以读写方式打开主程序，打开成功就说明没人
; 占用；打不开才去 taskkill 一次，无论成功与否都继续装，绝不中断安装。
!macro customCheckAppRunning
  Push $0
  Push $1
  IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 wybCheckDone
  ClearErrors
  FileOpen $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "r+"
  ${IfNot} ${Errors}
    FileClose $0
    Goto wybCheckDone
  ${EndIf}
  DetailPrint "主程序被占用，先关掉它"
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM "${APP_EXECUTABLE_FILENAME}" /T'
  Pop $1
  Sleep 800
  wybCheckDone:
  Pop $1
  Pop $0
!macroend

!macro customInit
  ; 3.5.31：上一版 3.5.28 是 per-machine 装的，机器上留着 HKLM 的安装登记，multiUser
  ; 看到它就把本次安装判成「所有用户」，快捷方式于是落到 C:\Users\Public\Desktop 和
  ; C:\ProgramData\...\Start Menu，跟「装到当前用户目录」自相矛盾。删 HKLM 要管理员，
  ; 所以这里直接强制按当前用户模式重来一次：$DESKTOP/$SMPROGRAMS 回到用户自己的位置。
  ${If} $installMode == "all"
    !insertmacro setInstallModePerUser
  ${EndIf}

  ; 默认目录无条件指向新路径。2.6.7 时这里带了一个「$INSTDIR\WuyouBeike.exe 存在就沿用
  ; 旧目录」的判断，结果老机器升级永远回到 C:\Program Files\WuyouBeike，用户看不到新路径。
  ; 现在直接覆盖注册表还原出来的旧路径：安装节的 uninstallOldVersion 会先跑旧卸载程序
  ; 把旧目录清干净，再装进新目录，等于升级时顺手搬家；工程数据在 %APPDATA%\WuyouBeike，
  ; 卸载程序不碰它，录像和工程都还在。
  ; 3.5.30：改成本用户目录（%LOCALAPPDATA%\Programs\WuyouBeike\Recorder），
  ; 这样安装过程完全不需要管理员权限。之前装 Program Files 时，装了 360 的机器上
  ; UAC/主动防御会把提权请求直接掐掉，安装卡死在第三步。
  ; 调用方（安装器外壳）用 /D 指定目录时，$INSTDIR 已经有值，这里就不再覆盖它。
  ; 3.5.33：上一版 3.5.32 静默安装落到了根目录 %LOCALAPPDATA%\Programs\WuyouBeike，
  ; 少了 Recorder 这一层。原因是 electron-builder 的 initMultiUser（在我们 customInit
  ; 之前跑）已经把 $INSTDIR 写成 "$LocalAppData\Programs\${APP_FILENAME}"，这个值不等于
  ; 下面那几个「Program Files 老路径」，条件不成立，覆盖逻辑就被跳过了。
  ; 现在把这两个根目录值也当默认值处理，改写成子目录——WuyouBeike 这个目录要留给
  ; 无忧备课桌面版，录课只是它底下的一个工具：
  ;   %LOCALAPPDATA%\Programs\WuyouBeike            ← 备课通根目录（留给桌面版）
  ;   %LOCALAPPDATA%\Programs\WuyouBeike\Recorder   ← 录课（本包）
  ;   %LOCALAPPDATA%\Programs\WuyouBeike\Beike      ← 备课通桌面版（将来）
  ${If} $INSTDIR == ""
  ${OrIf} $INSTDIR == "$LOCALAPPDATA\Programs\WuyouBeike"
  ${OrIf} $INSTDIR == "$LOCALAPPDATA\Programs\${APP_FILENAME}"
  ${OrIf} $INSTDIR == "$PROGRAMFILES64\WuyouBeike"
  ${OrIf} $INSTDIR == "$PROGRAMFILES\WuyouBeike"
  ${OrIf} $INSTDIR == "$PROGRAMFILES64\WuyouBeike\Recorder"
  ${OrIf} $INSTDIR == "$PROGRAMFILES\WuyouBeike\Recorder"
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\WuyouBeike\Recorder"
  ${EndIf}

  ; 更新时 NSIS 会先去跑旧版卸载程序（uninstallOldVersion）。在部分机器上这个旧卸载器
  ; 会返回退出码 2 且什么也不删（实测被安全软件拦着删 Program Files 里的文件），于是
  ; 安装被中断并弹出「Failed to uninstall old application files. Please try running the
  ; installer again.: 2」。这里先把旧版的卸载登记摘掉，卸载步骤就认为没有旧版、直接
  ; 覆盖写入——效果等同于升级，且不会再有机会弹那个框。
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"

  ; 3.5.33：上面这刀让 uninstallOldVersion 认为「没有旧版」，搬家这一步就没人做了，
  ; 于是旧目录原样留着（3.5.32 装进 %LOCALAPPDATA%\Programs\WuyouBeike 根目录那次，
  ; 卸载登记里 InstallLocation 还是空的，连旧卸载器都定位不到自己）。
  ; 这里自己探测：几个历史落点里只要有 WuyouBeike.exe、且不是本次要装的新目录，
  ; 就记下来，装完再把它的程序文件清掉（见下面 customInstall）。
  StrCpy $wybStaleDir ""
  ${If} $INSTDIR == "$LOCALAPPDATA\Programs\WuyouBeike\Recorder"
    ${If} $wybStaleDir == ""
    ${AndIf} ${FileExists} "$LOCALAPPDATA\Programs\WuyouBeike\WuyouBeike.exe"
      StrCpy $wybStaleDir "$LOCALAPPDATA\Programs\WuyouBeike"
    ${EndIf}
    ${If} $wybStaleDir == ""
    ${AndIf} ${FileExists} "$PROGRAMFILES64\WuyouBeike\Recorder\WuyouBeike.exe"
      StrCpy $wybStaleDir "$PROGRAMFILES64\WuyouBeike\Recorder"
    ${EndIf}
    ${If} $wybStaleDir == ""
    ${AndIf} ${FileExists} "$PROGRAMFILES\WuyouBeike\Recorder\WuyouBeike.exe"
      StrCpy $wybStaleDir "$PROGRAMFILES\WuyouBeike\Recorder"
    ${EndIf}
    ${If} $wybStaleDir == ""
    ${AndIf} ${FileExists} "$PROGRAMFILES64\WuyouBeike\WuyouBeike.exe"
      StrCpy $wybStaleDir "$PROGRAMFILES64\WuyouBeike"
    ${EndIf}
    ${If} $wybStaleDir == ""
    ${AndIf} ${FileExists} "$PROGRAMFILES\WuyouBeike\WuyouBeike.exe"
      StrCpy $wybStaleDir "$PROGRAMFILES\WuyouBeike"
    ${EndIf}
  ${EndIf}
!macroend

; 快捷方式名改为「无忧录课」（3.5.18 及之前叫「无忧备课 · 录课」，更早叫「无忧备课」）。
; 旧卸载程序会按自己的清单删旧 .lnk，但万一它没跑到（换了安装模式、旧目录已手删），
; 这里再兜一次，避免桌面同时躺两个图标。
!macro customInstall
  Delete "$DESKTOP\无忧备课.lnk"
  Delete "$SMPROGRAMS\无忧备课.lnk"
  Delete "$SMPROGRAMS\无忧备课\无忧备课.lnk"
  RMDir "$SMPROGRAMS\无忧备课"
  Delete "$DESKTOP\无忧备课 · 录课.lnk"
  Delete "$SMPROGRAMS\无忧备课 · 录课.lnk"
  Delete "$SMPROGRAMS\无忧备课 · 录课\无忧备课 · 录课.lnk"
  RMDir "$SMPROGRAMS\无忧备课 · 录课"

  ; 清掉旧版装错位置的残留程序文件（customInit 探测到的 $wybStaleDir）。
  ; 只按扩展名删本层文件、只删 electron 的两个子目录，再 RMDir 一次收尾：
  ; 这样装在根目录时，同级可能存在的 Recorder / Installer / 未来的 Beike 子目录
  ; 都不会被误删（RMDir 遇到非空目录会自己失败）。Program Files 下的残留没管理员
  ; 权限时删不动，RMDir 同样静默失败，不影响本次安装。
  ${If} $wybStaleDir != ""
    DetailPrint "清理旧版残留：$wybStaleDir"
    Delete "$wybStaleDir\*.exe"
    Delete "$wybStaleDir\*.dll"
    Delete "$wybStaleDir\*.pak"
    Delete "$wybStaleDir\*.bin"
    Delete "$wybStaleDir\*.dat"
    Delete "$wybStaleDir\*.json"
    Delete "$wybStaleDir\*.ico"
    Delete "$wybStaleDir\*.txt"
    Delete "$wybStaleDir\*.html"
    RMDir /r "$wybStaleDir\locales"
    RMDir /r "$wybStaleDir\resources"
    RMDir "$wybStaleDir"
  ${EndIf}
!macroend


; ----------------------------------------------------------------------------
; 逐帧动画的三个零件
; --------------------------------------------------------------------------

; 把某页的 7 帧位图放进 $PLUGINSDIR
!macro wybPageFrames IMGNAME
  File /oname=${IMGNAME}_1.bmp "${BUILD_RESOURCES_DIR}\${IMGNAME}_1.bmp"
  File /oname=${IMGNAME}_2.bmp "${BUILD_RESOURCES_DIR}\${IMGNAME}_2.bmp"
  File /oname=${IMGNAME}_3.bmp "${BUILD_RESOURCES_DIR}\${IMGNAME}_3.bmp"
  File /oname=${IMGNAME}_4.bmp "${BUILD_RESOURCES_DIR}\${IMGNAME}_4.bmp"
  File /oname=${IMGNAME}_5.bmp "${BUILD_RESOURCES_DIR}\${IMGNAME}_5.bmp"
  File /oname=${IMGNAME}_6.bmp "${BUILD_RESOURCES_DIR}\${IMGNAME}_6.bmp"
  File /oname=${IMGNAME}_7.bmp "${BUILD_RESOURCES_DIR}\${IMGNAME}_7.bmp"
!macroend

; 定时器回调：换下一帧，到第 7 帧就停表（停表后停在末帧的完整画面上）
!macro wybAnimTick TICKNAME IMGNAME
  Function ${TICKNAME}
    IntOp $0 $wybFrame + 1
    StrCpy $wybFrame $0
    ${If} $wybFrame > 7
      ${NSD_KillTimer} ${TICKNAME}
      Return
    ${EndIf}
    ${NSD_SetBitmap} $wybBmp "$PLUGINSDIR\${IMGNAME}_$wybFrame.bmp" $wybBmpOld
  FunctionEnd
!macroend

; 页面主体：页头文案 + 解图 + 建控件 + 起定时器 + 显示
; 自定义页不会自己生成页头文字，不设的话会沿用上一页的标题 —— 那一版用户看到的
; 就是「安装选项 / 为哪位用户安装该应用？」「选定安装位置 / 选定 WuyouBeike 要安装的
; 文件夹」残留在我们自己的动画页上，一眼看去跟没改一样。
!macro wybAnimPage IMGNAME TICKNAME TITLE SUBTITLE
  !insertmacro MUI_HEADER_TEXT "${TITLE}" "${SUBTITLE}"
  InitPluginsDir
  SetOutPath $PLUGINSDIR
  !insertmacro wybPageFrames ${IMGNAME}

  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateBitmap} 0 0 100% 100% ""
  Pop $wybBmp
  ; SS_CENTERIMAGE(512)：位图 1:1、在控件里居中。位图必须按页面内容区实际大小出
  ; （约 503x215），图比控件高就会被上下直接切掉——3.5.22 用 339x314 出帧，功能页
  ; 标题就是这么被裁的；3.5.24 试过 SS_REALSIZECONTROL(0x40) 铺满，静态位图不绘制、
  ; 整页变白，已回退。
  ${NSD_AddStyle} $wybBmp 512
  ${NSD_SetBitmap} $wybBmp "$PLUGINSDIR\${IMGNAME}_1.bmp" $wybBmpOld

  StrCpy $wybFrame 1
  ${NSD_CreateTimer} ${TICKNAME} 220
  nsDialogs::Show
  ${NSD_KillTimer} ${TICKNAME}
!macroend


; 一、欢迎页
!macro customWelcomePage
  Page custom wybWelcomePageCreate

  Function wybWelcomePageCreate
    !insertmacro wybAnimPage installerPageWelcome wybWelcomeTick "开始安装" "装好一个工具，从备课到录课一条流程"
  FunctionEnd

  !insertmacro wybAnimTick wybWelcomeTick installerPageWelcome
!macroend

; 二、功能页（目录选完、开装之前）
!macro customPageAfterChangeDir
  Page custom wybFeaturePageCreate

  Function wybFeaturePageCreate
    !insertmacro wybAnimPage installerPageFeature wybFeatureTick "无忧录课能做什么" "六件事，装完当天就能用"
  FunctionEnd

  !insertmacro wybAnimTick wybFeatureTick installerPageFeature
!macroend

; 三、完成页：点「完成」直接启动软件
!macro customFinishPage
  Page custom wybFinishPageCreate wybFinishPageLeave

  Function wybFinishPageCreate
    !insertmacro wybAnimPage installerPageFinish wybFinishTick "安装完成" "从第一节课开始录"
  FunctionEnd

  !insertmacro wybAnimTick wybFinishTick installerPageFinish

  ; 点「完成」就打开刚装好的程序。
  ; 不 insert 模板的 StartApp（common.nsh:123）：那个宏第一行是 `Var /GLOBAL startAppArgs`，
  ; 而 installSection.nsh 已经展开过一次，再插一次就是 "variable startAppArgs already
  ; declared"；$launchLink 也只是在 installSection 里才被赋值。所以这里自己发一次
  ; ShellExecute，只依赖 $INSTDIR 与 APP_EXECUTABLE_FILENAME 这两个编译期就有的名字。
  Function wybFinishPageLeave
    ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      HideWindow
      ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" ""
    ${EndIf}
  FunctionEnd
!macroend

!endif ; ifndef BUILD_UNINSTALLER
