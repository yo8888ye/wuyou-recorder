// The page the phone loads. Everything is inline: no CDN, no bundler output,
// nothing that needs the internet — the phone may well be on a hotspot with no
// data plan, and the desktop may have no uplink at all.

export const PHONE_PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
<meta name="theme-color" content="#1f2a44" />
<title>无忧录课 · 手机摄像头</title>
<style>
  :root { color-scheme: light; --bg:#eef3fc; --card:#ffffff; --line:#e2e9f6; --ink:#0f1d3a; --muted:#66758c;
          --navy:#17254c; --navy-2:#1b2d5c; --blue:#2456e6; --blue-lo:#1b3f9e; --ok:#16a34a; --warn:#f5920b; --red:#e5484d; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { margin:0; }
  body { min-height:100vh; overflow-x:hidden; color:var(--ink); background:var(--bg);
         font:16px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
         padding-bottom:max(20px,env(safe-area-inset-bottom)); }

  /* 顶栏：和电脑端同一套深蓝骨架，压一层细腻高光，读起来像产品而不是设置页 */
  .brand { position:relative; padding:max(16px,env(safe-area-inset-top)) 18px 44px;
           background:linear-gradient(165deg,var(--navy-2) 0%,var(--navy) 62%,#12203f 100%);
           color:#fff; border-radius:0 0 22px 22px;
           box-shadow:0 10px 24px -8px rgba(23,37,76,.45); }
  .brand::after { content:""; position:absolute; inset:0; border-radius:inherit; pointer-events:none;
           background:radial-gradient(600px 200px at 18% -30%,rgba(255,255,255,.16),transparent 70%); }
  .brandRow { display:flex; align-items:center; gap:12px; position:relative; }
  /* 副标题和连接胶囊同一行：标题行就交给标题，胶囊靠右，不会把标题挤成两行。 */
  .brandSecond { display:flex; align-items:center; gap:10px; margin-top:3px; }
  .mark { flex:none; width:40px; height:40px; border-radius:12px; display:grid; place-items:center;
          background:linear-gradient(150deg,#4f7bff,#2456e6); font-weight:700; font-size:18px;
          box-shadow:0 6px 16px -4px rgba(36,86,230,.7), inset 0 1px 0 rgba(255,255,255,.35); }
  h1 { font-size:19px; margin:0; letter-spacing:.02em; font-weight:650; }
  .sub { color:var(--topbar-dim,#c8d5ee); font-size:12.5px; margin-top:2px; }
  .linkChip { margin-left:auto; flex:none; display:flex; align-items:center; gap:6px; white-space:nowrap;
              padding:6px 11px; border-radius:999px; font-size:12px; color:#dce6f9;
              background:rgba(255,255,255,.12); border:1px solid rgba(255,255,255,.18); backdrop-filter:blur(8px); }
  .dot { width:8px; height:8px; border-radius:50%; background:var(--warn); box-shadow:0 0 0 3px rgba(245,146,11,.18); transition:background .2s, box-shadow .2s; }
  .dot.on { background:#34d399; box-shadow:0 0 0 3px rgba(52,211,153,.2); }

  /* 内容区整体上浮，压住顶栏底边，形成 App 常见的「内容压在页头上」的层次 */
  .sheet { position:relative; margin:-28px 14px 0; display:flex; flex-direction:column; gap:12px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:18px; padding:14px;
          box-shadow:0 12px 28px -18px rgba(23,37,76,.35), 0 1px 2px rgba(23,37,76,.04); }

  /* 预览：这块是产品的脸。未开时是一块带取景标记的深色画框，开了就是实拍画面 */
  .stage { padding:10px; }
  .view { position:relative; }
  .video { width:100%; aspect-ratio:3/4; max-height:40vh; background:#0b1220; border-radius:13px; object-fit:cover; display:block; }
  /* 还没开摄像头时别给一片死黑：给个取景框的样子，让人知道这块是画面位 */
  .view::after { content:""; position:absolute; inset:0; border-radius:13px; pointer-events:none;
                 background:linear-gradient(180deg,rgba(23,37,76,.10),rgba(11,18,32,.34)); opacity:0; }
  .placeholder { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:10px;
                 pointer-events:none; color:#c9d7f2; text-align:center; padding:0 26px; transition:opacity .25s; }
  .placeholder .cam { width:56px; height:56px; border-radius:16px; display:grid; place-items:center;
                      background:rgba(255,255,255,.10); border:1px dashed rgba(201,215,242,.55); }
  .placeholder .cam svg { width:26px; height:26px; }
  .placeholder .tip { font-size:13px; line-height:1.6; color:#9fb2d4; }
  .corner { position:absolute; width:18px; height:18px; border:2px solid rgba(201,215,242,.5); }
  .corner.tl { left:14px; top:14px; border-right:0; border-bottom:0; border-radius:5px 0 0 0; }
  .corner.tr { right:14px; top:14px; border-left:0; border-bottom:0; border-radius:0 5px 0 0; }
  .corner.bl { left:14px; bottom:14px; border-right:0; border-top:0; border-radius:0 0 0 5px; }
  .corner.br { right:14px; bottom:14px; border-left:0; border-top:0; border-radius:0 0 5px 0; }
  body.live .placeholder, body.live .corner { opacity:0; }

  .recBar { display:none; align-items:center; gap:8px; margin:10px 2px 0; font-size:13px; font-weight:600; color:var(--red); }
  .recBar .dot { background:var(--red); animation:pulse 1.4s ease-in-out infinite; }
  @keyframes pulse { 0%,100%{ box-shadow:0 0 0 0 rgba(229,72,77,.45); } 50%{ box-shadow:0 0 0 7px rgba(229,72,77,0); } }

  .meter { height:8px; background:#eef2fa; border:1px solid var(--line); border-radius:6px; margin-top:10px; overflow:hidden; }
  .meter i { display:block; height:100%; width:0%; border-radius:5px;
             background:linear-gradient(90deg,#4f7bff,#22c3a6 70%,#f5920b); transition:width .08s linear; }

  /* 分段控件：同一组里只该有一个亮着的，用它区分「摄像头 / 分辨率」这类二选一 */
  .seg { display:flex; gap:4px; padding:3px; margin-top:10px; border-radius:12px; background:#f1f5fc; border:1px solid var(--line); }
  .seg .chip { flex:1; text-align:center; border:0; background:transparent; border-radius:9px; padding:9px 6px; font-size:13.5px; color:var(--muted); font-weight:500; transition:background .16s, color .16s, box-shadow .16s; }
  .seg .chip.on { background:rgba(36,86,230,.10); color:var(--blue-lo); font-weight:650; box-shadow:inset 0 0 0 1px rgba(36,86,230,.22); }

  /* 开关型 chip（方向 / 镜像 / 麦克风）：亮起才是有意义的「开」 */
  .chips { display:flex; flex-wrap:wrap; gap:8px; margin-top:10px; }
  .chip { border:1px solid var(--line); background:#f7fafe; border-radius:999px; padding:8px 14px; font-size:13px; color:var(--muted); transition:background .16s, color .16s, border-color .16s; }
  .chip.on { border-color:rgba(36,86,230,.55); color:var(--blue-lo); background:rgba(36,86,230,.08); font-weight:600; }

  .row { display:flex; gap:8px; margin-top:12px; }
  button { flex:1; border:1px solid var(--line); background:#f4f7fe; color:var(--ink); border-radius:13px;
           padding:13px 10px; font-size:15px; font-weight:600; transition:transform .12s ease, box-shadow .18s, background .18s; }
  button:active { transform:scale(.975); }
  button.primary { background:linear-gradient(160deg,#4f7bff,var(--blue) 70%); border-color:transparent; color:#fff;
                   box-shadow:0 10px 22px -10px rgba(36,86,230,.85), inset 0 1px 0 rgba(255,255,255,.28); }
  button:disabled { opacity:.5; animation:none; }
  button.danger { flex:1; background:#fff6f6; border-color:#f6d5d7; color:#c0393f; }

  /* 配对：扫码进来时它自己会收起来，所以做得轻，别抢预览的位置 */
  .pairHead { display:flex; align-items:center; gap:8px; font-size:13px; color:var(--muted); }
  .code { display:flex; gap:8px; margin-top:10px; }
  .code input { flex:1; min-width:0; background:#f4f7fe; border:1px solid var(--line); color:var(--ink); border-radius:12px;
                padding:12px; font-size:22px; letter-spacing:6px; text-align:center; font-variant-numeric:tabular-nums; }
  .code input:focus { outline:none; border-color:var(--blue); box-shadow:0 0 0 3px rgba(36,86,230,.12); }
  .code button { flex:0 0 92px; }

  .hint { font-size:12.5px; color:var(--muted); line-height:1.65; }
  .hint b { color:#3c4b66; }
  code { background:#f1f5fc; padding:1px 5px; border-radius:5px; font-size:12px; }

  /* 证书说明折起来：只有连不上时才值得读，别让它常驻挤占首屏 */
  details.help { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:0 14px; }
  details.help summary { list-style:none; cursor:pointer; padding:13px 0; font-size:13px; color:#3c4b66; font-weight:600; display:flex; align-items:center; justify-content:space-between; }
  details.help summary::-webkit-details-marker { display:none; }
  details.help summary::after { content:"›"; color:var(--muted); transform:rotate(90deg); transition:transform .18s; }
  details.help[open] summary::after { transform:rotate(-90deg); }
  details.help .hint { padding:0 0 14px; }
</style>
</head>
<body>
<div class="brand">
  <div class="brandRow">
    <div class="mark">录</div>
    <div>
      <h1>手机摄像头</h1>
    </div>
  </div>
  <div class="brandSecond">
    <div class="sub">当录课的外接摄像头</div>
    <div class="linkChip"><span class="dot" id="linkDot"></span><span id="linkState">未连接电脑</span></div>
  </div>
</div>

<div class="sheet">
  <section class="card stage">
    <div class="view">
      <canvas id="preview" class="video"></canvas>
      <span class="corner tl"></span><span class="corner tr"></span><span class="corner bl"></span><span class="corner br"></span>
      <div class="placeholder">
        <div class="cam"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="2.5" y="6" width="12.5" height="12" rx="2.5"/><path d="M15 11.2l5.2-2.6v6.8L15 12.8"/></svg></div>
        <div class="tip">这块是电脑上的画面位<br/>点下面「开启摄像头」开始取景</div>
      </div>
    </div>
    <video id="source" autoplay playsinline muted style="display:none"></video>
    <div class="recBar" id="recState"><span class="dot" id="recDot"></span><span id="recText">电脑正在录制</span></div>
    <div class="hint" id="deskState" style="display:none;margin-top:8px"></div>
    <div class="meter" id="micMeter" style="display:none" title="手机麦克风的音量：说话时该有明显的起伏"><i></i></div>
    <div class="hint" id="micHint" style="display:none;margin-top:6px">这条是手机麦克风的音量：平着不动说明没声，贴顶说明离得太近</div>

    <div class="seg">
      <span class="chip on" data-cam="environment">后置</span>
      <span class="chip" data-cam="user">前置</span>
    </div>
    <div class="seg">
      <span class="chip on" data-res="1280x720">720p</span>
      <span class="chip" data-res="1920x1080">1080p</span>
    </div>
    <div class="chips">
      <span class="chip" id="rotChip">画面方向：自动</span>
      <span class="chip" id="mirrorChip">镜像：关</span>
      <span class="chip on" id="micChip">带上麦克风</span>
    </div>

    <div class="row">
      <button class="primary" id="startBtn">开启摄像头</button>
    </div>
    <div class="row" id="linkRow" style="display:none">
      <button class="danger" id="disconnectBtn">断开电脑连接</button>
    </div>
    <div class="hint" style="margin-top:10px">画面先在这块里取景，电脑那边开录时它就是你的机位。手机摆稳、镜头对着自己，别让屏幕光打到脸。</div>
  </section>

  <section class="card" id="pairCard">
    <div class="pairHead"><span class="dot"></span><span id="pairState">等待输入电脑上的 4 位配对码</span></div>
    <div class="code">
      <input id="codeInput" inputmode="numeric" maxlength="4" placeholder="0000" />
      <button class="primary" id="pairBtn">配对</button>
    </div>
    <div class="hint" style="margin-top:10px">配对码在电脑录课界面的「手机当摄像头」面板里。手机与电脑要在同一个网络——没有 WiFi 时，手机开热点、电脑连这个热点也行。</div>
  </section>

  <details class="help">
    <summary>连不上？证书与热点说明</summary>
    <div class="hint">
      <b>第一次打开会提示「此网站证书不受信任」</b>，这是本机自签证书，属于正常现象：<br/>
      · iPhone：点「显示详细信息」→「访问此网站」→ 再点一次「继续访问」。<br/>
      · iPhone 若一直提示，把证书装成描述文件：Safari 打开本页 → 弹窗选「允许」下载 → 设置 → 通用 → VPN与设备管理 → 安装 → 设置 → 通用 → 关于本机 → 证书信任设置 → 打开开关。<br/>
      · Android / Chrome：点「高级」→「继续前往（不安全）」。<br/>
      · 热点场景：电脑连上手机热点后，电脑上会显示新的地址，用新地址重新打开本页即可。
    </div>
  </details>
</div>

<script>
(function () {
  // 扫码进来时地址带 ?code=8586：直接用它，省掉在手机上敲 4 位数字。
  var fromUrl = "";
  try { fromUrl = new URLSearchParams(location.search).get("code") || ""; } catch (e) {}
  if (!/^\\d{4}$/.test(fromUrl)) fromUrl = "";
  var code = fromUrl || localStorage.getItem("wuyou.phone.code") || "";
  if (code) localStorage.setItem("wuyou.phone.code", code);
  var pc = null, stream = null, camera = "environment", res = "1280x720", withMic = true;
  // iOS Safari 给的相机帧是「传感器原生横向」的，页面里的 <video> 由系统负责转正，
  // 但这条 track 一进 WebRTC / MediaRecorder 就没人转，录出来的人像只能是横的。
  // 所以这里把相机帧画进一块 9:16 的 canvas，自己决定旋转，再把 canvas 的流发出去。
  var rawStream = null, canvasStream = null, drawTimer = 0, rotMode = -1, mirror = false;
  // 信令走普通 HTTPS 长轮询：POST 发、GET 收。手机浏览器连 wss 到自签证书的主机
  // 有时静默失败（页面照样显示「已就绪」，电脑却什么也没收到），HTTPS 请求则一直通。
  var linkConnected = false, polling = false, pollFails = 0;
  var recStartedAt = 0, recTimer = 0;
  var meterCtx = null, meterAnalyser = null, meterBuf = null, meterRaf = 0;
  var started = false;
  var $ = function (id) { return document.getElementById(id); };

  function setLink(text, on) {
    $("linkState").textContent = text;
    $("linkDot").className = "dot" + (on ? " on" : "");
  }

  function send(msg) {
    if (!linkConnected) return;
    fetch("/api/send?code=" + encodeURIComponent(code), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(msg)
    }).catch(function () {});
  }

  $("codeInput").value = code;
  $("pairBtn").onclick = function () {
    var value = $("codeInput").value.trim();
    if (value.length !== 4) { $("pairState").textContent = "请输入 4 位配对码"; return; }
    code = value;
    localStorage.setItem("wuyou.phone.code", code);
    connect();
  };

  document.querySelectorAll(".chip[data-cam]").forEach(function (chip) {
    chip.onclick = function () {
      document.querySelectorAll(".chip[data-cam]").forEach(function (c) { c.className = "chip"; });
      chip.className = "chip on";
      camera = chip.getAttribute("data-cam");
      if (started) start(); else flipLocal();
    };
  });
  document.querySelectorAll(".chip[data-res]").forEach(function (chip) {
    chip.onclick = function () {
      document.querySelectorAll(".chip[data-res]").forEach(function (c) { c.className = "chip"; });
      chip.className = "chip on";
      res = chip.getAttribute("data-res");
      if (started) start();
    };
  });
  $("micChip").onclick = function () {
    withMic = !withMic;
    $("micChip").className = "chip" + (withMic ? " on" : "");
    if (started) start();
  };

  function flipLocal() {
    // Switching camera before streaming just retries getUserMedia.
    start();
  }

  function two(n) { return n < 10 ? "0" + n : "" + n; }
  function fmtClock(sec) {
    var m = Math.floor(sec / 60), s = sec % 60;
    return two(m) + ":" + two(s);
  }

  // 电脑端在录没在录。手机上看不到电脑屏幕，这条是唯一能确认"真的开始了"的地方。
  function setDeskRecording(on) {
    var el = $("recState");
    if (!el) return;
    if (on) {
      if (!recStartedAt) recStartedAt = Date.now();
      el.style.display = "flex";
      $("recText").textContent = "电脑正在录制 00:00";
      if (!recTimer) {
        recTimer = setInterval(function () {
          var sec = Math.floor((Date.now() - recStartedAt) / 1000);
          $("recText").textContent = "电脑正在录制 " + fmtClock(sec);
        }, 1000);
      }
    } else {
      recStartedAt = 0;
      if (recTimer) { clearInterval(recTimer); recTimer = 0; }
      el.style.display = "none";
    }
  }

  // 手机麦克风的实时电平。电脑那边只能事后听，开口前想确认"手机收不收得到声"，
  // 只有手机自己有这个数据。
  function stopMeter() {
    if (meterRaf) { cancelAnimationFrame(meterRaf); meterRaf = 0; }
    if (meterCtx) { try { meterCtx.close(); } catch (e) {} meterCtx = null; }
    meterAnalyser = null; meterBuf = null;
    var bar = document.querySelector("#micMeter i");
    if (bar) bar.style.width = "0%";
    if ($("micMeter")) $("micMeter").style.display = "none";
    if ($("micHint")) $("micHint").style.display = "none";
  }

  function startMeter() {
    stopMeter();
    if (!rawStream || rawStream.getAudioTracks().length === 0) return;
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      meterCtx = new Ctx();
      if (meterCtx.state === "suspended") meterCtx.resume();
      var srcNode = meterCtx.createMediaStreamSource(rawStream);
      meterAnalyser = meterCtx.createAnalyser();
      meterAnalyser.fftSize = 512;
      srcNode.connect(meterAnalyser);
      meterBuf = new Uint8Array(meterAnalyser.fftSize);
      $("micMeter").style.display = "block";
      $("micHint").style.display = "block";
      var tick = function () {
        if (!meterAnalyser || !meterBuf) return;
        meterAnalyser.getByteTimeDomainData(meterBuf);
        var peak = 0;
        for (var i = 0; i < meterBuf.length; i++) {
          var v = Math.abs(meterBuf[i] - 128) / 128;
          if (v > peak) peak = v;
        }
        var pct = Math.min(100, Math.round(peak * 190));
        var bar = document.querySelector("#micMeter i");
        if (bar) bar.style.width = pct + "%";
        meterRaf = requestAnimationFrame(tick);
      };
      tick();
    } catch (e) { stopMeter(); }
  }

  function stopStream() {
    stopMeter();
    if (drawTimer) { cancelAnimationFrame(drawTimer); drawTimer = 0; }
    if (rawStream) { rawStream.getTracks().forEach(function (t) { t.stop(); }); rawStream = null; }
    if (canvasStream) { canvasStream.getTracks().forEach(function (t) { t.stop(); }); canvasStream = null; }
    stream = null;
  }

  // 旋转步数：先看帧本身是不是已经竖着了。
  // Android / 新版 iOS 的 <video> 会替我们把竖拍转正，帧就是竖的（vh > vw）；
  // 这时候再转 90° 只会把画面转歪。只有帧仍是传感器原生横向时才按手机朝向补一次。
  function rotationSteps(framePortrait) {
    if (rotMode >= 0) return rotMode;
    if (framePortrait) return 0;
    var angle = 0;
    try {
      if (screen.orientation && typeof screen.orientation.angle === "number") angle = screen.orientation.angle;
      else if (typeof window.orientation === "number") angle = window.orientation;
    } catch (e) {}
    // 竖着拿（0/180）：横向帧要顺时针转 90°；横着拿就用原方向。
    if (angle === 0 || angle === 180 || angle === -180) return 1;
    return 0;
  }

  var rotLabels = ["自动", "0°", "90°", "180°", "270°"];
  function updateRotChip() {
    var chip = $("rotChip");
    if (!chip) return;
    chip.textContent = "画面方向：" + rotLabels[rotMode + 1];
    chip.className = "chip" + (rotMode >= 0 ? " on" : "");
  }

  function drawLoop() {
    var src = $("source"), canvas = $("preview");
    if (!src || !canvas) return;
    var vw = src.videoWidth, vh = src.videoHeight;
    if (!vw || !vh) { drawTimer = requestAnimationFrame(drawLoop); return; }
    var steps = rotationSteps(vh > vw);
    var odd = steps % 2 === 1;
    var cw = odd ? vh : vw, ch = odd ? vw : vh;
    if (canvas.width !== cw) canvas.width = cw;
    if (canvas.height !== ch) canvas.height = ch;
    var ctx = canvas.getContext("2d");
    ctx.save();
    ctx.translate(cw / 2, ch / 2);
    ctx.rotate((steps * Math.PI) / 2);
    // 镜像只在屏幕空间加，转正之后再翻，不然会把旋转和翻转的次序搅在一起。
    if (mirror) ctx.scale(-1, 1);
    ctx.drawImage(src, -vw / 2, -vh / 2, vw, vh);
    ctx.restore();
    drawTimer = requestAnimationFrame(drawLoop);
  }

  // canvas 的流 + 相机原始音频（音频不需要转）。
  function buildOutput() {
    var canvas = $("preview");
    var out = null;
    try {
      if (canvas && typeof canvas.captureStream === "function") out = canvas.captureStream(30);
    } catch (e) { out = null; }
    if (!out && rawStream) out = rawStream;
    if (out && out !== rawStream && rawStream && withMic) {
      rawStream.getAudioTracks().forEach(function (track) { out.addTrack(track); });
    }
    return out;
  }

  async function start() {
    $("startBtn").disabled = true;
    $("startBtn").textContent = "正在开启…";
    stopStream();
    try {
      rawStream = await navigator.mediaDevices.getUserMedia({
        audio: withMic ? { echoCancellation: true, noiseSuppression: true } : false,
        video: { facingMode: camera, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } }
      });
      var size = res.split("x");
      var track = rawStream.getVideoTracks()[0];
      if (track) {
        try { await track.applyConstraints({ width: { ideal: Number(size[0]) }, height: { ideal: Number(size[1]) } }); } catch (e) {}
      }
      var src = $("source");
      src.srcObject = rawStream;
      try { await src.play(); } catch (e) {}
      if (drawTimer) { cancelAnimationFrame(drawTimer); drawTimer = 0; }
      drawTimer = requestAnimationFrame(drawLoop);
      stream = buildOutput();
      startMeter();
      started = true;
      $("startBtn").textContent = "重新开启";
      document.body.classList.add("live");
      $("startBtn").disabled = false;
      setLink(linkConnected ? "已就绪，等待电脑接收" : "摄像头已开，等待配对", true);
      renegotiate();
    } catch (error) {
      $("startBtn").disabled = false;
      $("startBtn").textContent = "开启摄像头";
      setLink("无法打开摄像头：" + (error && error.name ? error.name : error), false);
    }
  }
  $("mirrorChip").onclick = function () {
    mirror = !mirror;
    $("mirrorChip").textContent = "镜像：" + (mirror ? "开" : "关");
    $("mirrorChip").className = "chip" + (mirror ? " on" : "");
    if (stream) renegotiate();
  };
  $("rotChip").onclick = function () {
    rotMode = rotMode >= 3 ? -1 : rotMode + 1;
    updateRotChip();
    // 流本身换了方向，让电脑那边重新协商一次，别继续用旧的分辨率。
    if (stream) renegotiate();
  };
  updateRotChip();
  $("startBtn").onclick = start;

  // 断开这一块：手机端自己收工——停传输、关摄像头、回到配对态，电脑那边随之离线。
  // 收页面/锁屏不等于断开，只有这个按钮（或电脑端断开、连不上电脑）才真正退回去。
  function setLinkedUI(on) {
    $("linkRow").style.display = on ? "flex" : "none";
  }
  function resetToPair(text) {
    linkConnected = false;
    polling = false;
    if (pc) { try { pc.close(); } catch (e) {} pc = null; }
    setLinkedUI(false);
    setLink(text, false);
    $("deskState").style.display = "none";
    setDeskRecording(false);
    $("pairCard").style.display = "block";
    document.body.classList.remove("live");
    $("pairState").textContent = text;
  }

  // 电脑端推过来的一行：机位、排布、手机麦。录之前扫一眼就知道会不会白录。
  function renderDeskState(msg) {
    var cam = msg.cameraMode === "dual" ? "电脑 + 手机双机位" : "只用手机";
    var layout = cam === "电脑 + 手机双机位" ? (msg.cameraLayout === "pip" ? "画中画" : "并排") : "";
    var mic = msg.micMode === "mix" ? "手机麦 + 电脑麦混音" : "只用手机麦";
    var parts = ["电脑端：" + cam];
    if (layout) parts.push(layout);
    parts.push(mic);
    parts.push(msg.micMuted ? "手机麦已静音" : "手机麦开");
    var el = $("deskState");
    el.textContent = parts.join(" · ");
    el.style.display = "block";
  }
  $("disconnectBtn").onclick = function () {
    stopStream();
    started = false;
    $("startBtn").textContent = "开启摄像头";
    $("startBtn").disabled = false;
    var canvas = $("preview");
    if (canvas) {
      try { canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height); } catch (e) {}
    }
    setDeskRecording(false);
    resetToPair("已断开电脑。重新连接请输入电脑上的新配对码");
  };

  function renegotiate() {
    if (!linkConnected) return;
    if (!stream) { send({ type: "need-stream" }); return; }
    send({ type: "need-offer" });
  }

  function createPeer() {
    if (pc) { pc.close(); pc = null; }
    pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: "max-bundle" });
    pc.onicecandidate = function (event) {
      if (event.candidate) send({ type: "ice", candidate: event.candidate.toJSON ? event.candidate.toJSON() : event.candidate });
    };
    pc.onconnectionstatechange = function () {
      var state = pc.connectionState;
      if (state === "connected") { setLink("已连上电脑 · 正在传输画面", true); setLinkedUI(true); }
      else if (state === "failed" || state === "disconnected") setLink("连接中断，请确认手机和电脑在同一网络", false);
    };
    pc.onnegotiationneeded = function () { renegotiate(); };
  }

  async function onOffer(offer) {
    if (!stream) { send({ type: "need-stream" }); return; }
    createPeer();
    stream.getTracks().forEach(function (track) { pc.addTrack(track, stream); });
    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    var answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    send({ type: "answer", sdp: pc.localDescription.toJSON ? pc.localDescription.toJSON() : pc.localDescription });
  }

  function handle(msg) {
    if (msg.type === "desk-state") { renderDeskState(msg); return; }
    if (msg.type === "desk-recording") { setDeskRecording(!!msg.recording); return; }
    if (msg.type === "error") {
      setLink(msg.message, false);
      $("pairCard").style.display = "block";
      $("pairState").textContent = msg.message;
      return;
    }
    if (msg.type === "peer") {
      if (msg.connected) { $("pairCard").style.display = "none"; renegotiate(); }
      return;
    }
    if (msg.type === "offer") {
      onOffer(msg.sdp).catch(function (e) { setLink("协商失败：" + e, false); });
      return;
    }
    if (msg.type === "ice" && pc) {
      pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(function () {});
    }
  }

  function connect() {
    polling = false;
    linkConnected = false;
    setLink("正在连接电脑…", false);
    poll();
  }

  function poll() {
    if (polling) return;
    polling = true;
    fetch("/api/poll?code=" + encodeURIComponent(code), { cache: "no-store" })
      .then(function (res) {
        if (res.status === 403) {
          polling = false;
          linkConnected = false;
          setLinkedUI(false);
          setLink("配对码不对，请核对电脑上显示的数字", false);
          $("pairCard").style.display = "block";
          $("pairState").textContent = "配对码不对，请重新输入";
          return null;
        }
        return res.json();
      })
      .then(function (list) {
        if (!list) return;
        polling = false;
        pollFails = 0;
        if (!linkConnected) {
          linkConnected = true;
          $("pairCard").style.display = "none";
          $("pairState").textContent = "已配对";
          setLink(started ? "已就绪，等待电脑接收" : "已配对，请开启摄像头", true);
        }
        setLinkedUI(true);
        (list || []).forEach(handle);
        poll();
      })
      .catch(function () {
        polling = false;
        pollFails += 1;
        // 两种「连不上」得分开算：还没配对就失败，多半是码填错了，三次足够；
        // 已经连着的时候失败，最常见的是手机切网、锁屏一阵、路由器抖一下——
        // 三次（9 秒）就判死会把一次十几秒的网络波动变成「要重新扫码」。
        // 已连接状态给 30 秒宽限（10 次 × 3 秒），期间手机上写明「正在重连」。
        var giveUpAt = linkConnected ? 10 : 3;
        if (pollFails >= giveUpAt) {
          resetToPair(
            linkConnected
              ? "连不上电脑了（30 秒内没恢复）。电脑端点过「断开连接」的话，请重新扫码"
              : "连接电脑失败：核对配对码，确认电脑还在「手机当摄像头」面板"
          );
          return;
        }
        if (!linkConnected) setLink("连接电脑失败：检查配对码与网络", false);
        else setLink("网络断了一下，正在重连…（" + (giveUpAt - pollFails) + " 次后回配对）", false);
        setTimeout(poll, 3000);
      });
  }

  if (code) connect();

  if ("wakeLock" in navigator) {
    navigator.wakeLock.request("screen").catch(function () {});
  }
})();
</script>
</body>
</html>`;
