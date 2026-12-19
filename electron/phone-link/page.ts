// The page the phone loads. Everything is inline: no CDN, no bundler output,
// nothing that needs the internet — the phone may well be on a hotspot with no
// data plan, and the desktop may have no uplink at all.

export const PHONE_PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
<meta name="theme-color" content="#1f2a44" />
<title>无忧备课 · 手机摄像头</title>
<style>
  :root { color-scheme: dark; --bg:#111827; --card:#1b2437; --line:#2c3a55; --ink:#e7edf7; --muted:#93a2bb; --blue:#3d7bff; --ok:#22c55e; --warn:#f59e0b; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body { margin:0; min-height:100vh; background:var(--bg); color:var(--ink); font:16px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif; padding:max(16px,env(safe-area-inset-top)) 16px max(16px,env(safe-area-inset-bottom)); }
  h1 { font-size:19px; margin:0 0 4px; }
  .sub { color:var(--muted); font-size:13px; margin-bottom:16px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:14px; margin-bottom:12px; }
  .video { width:100%; max-height:62vh; background:#000; border-radius:12px; object-fit:contain; display:block; }
  .row { display:flex; gap:8px; margin-top:10px; }
  button { flex:1; border:1px solid var(--line); background:#243049; color:var(--ink); border-radius:12px; padding:12px 10px; font-size:15px; font-weight:600; }
  button.primary { background:var(--blue); border-color:var(--blue); color:#fff; }
  button:disabled { opacity:.45; }
  button.danger { border-color:#4b2330; background:#2a1620; color:#ff9aa2; }
  .code { display:flex; gap:8px; margin-top:10px; }
  .code input { flex:1; background:#0e1626; border:1px solid var(--line); color:var(--ink); border-radius:12px; padding:12px; font-size:22px; letter-spacing:6px; text-align:center; font-variant-numeric:tabular-nums; }
  .chips { display:flex; flex-wrap:wrap; gap:8px; margin-top:10px; }
  .chip { border:1px solid var(--line); background:#243049; border-radius:999px; padding:8px 14px; font-size:13px; color:var(--muted); }
  .chip.on { border-color:var(--blue); color:#fff; background:#1d3a72; }
  .state { display:flex; align-items:center; gap:8px; font-size:13px; color:var(--muted); }
  .dot { width:8px; height:8px; border-radius:50%; background:var(--warn); }
  .dot.on { background:var(--ok); }
  .hint { font-size:12.5px; color:var(--muted); }
  .hint b { color:#cbd7ea; }
  .meter { height:6px; background:#0e1626; border:1px solid var(--line); border-radius:4px; margin-top:8px; overflow:hidden; }
  .meter i { display:block; height:100%; width:0%; background:linear-gradient(90deg,#3d7bff,#22c55e); transition:width .1s linear; }
  .rec { color:#ff9aa2; }
  code { background:#0e1626; padding:1px 5px; border-radius:5px; }
</style>
</head>
<body>
<h1>无忧备课 · 手机摄像头</h1>
<div class="sub">把这部手机当作录课的外接摄像头 / 麦克风</div>

<div class="card" id="pairCard">
  <div class="state"><span class="dot"></span><span id="pairState">等待输入电脑上的 4 位配对码</span></div>
  <div class="code">
    <input id="codeInput" inputmode="numeric" maxlength="4" placeholder="0000" />
    <button class="primary" style="flex:0 0 96px" id="pairBtn">配对</button>
  </div>
  <div class="hint" style="margin-top:10px">配对码显示在电脑录课界面的「手机当摄像头」面板里。手机与电脑要在同一个网络——没有 WiFi 时，手机开热点、电脑连这个热点即可。</div>
</div>

<div class="card">
  <canvas id="preview" class="video"></canvas>
  <video id="source" autoplay playsinline muted style="display:none"></video>
  <div class="chips">
    <span class="chip" id="rotChip">画面方向：自动</span>
    <span class="chip" id="mirrorChip">镜像：关</span>
    <span class="chip on" data-cam="environment">后置摄像头</span>
    <span class="chip" data-cam="user">前置摄像头</span>
    <span class="chip on" data-res="1280x720">720p</span>
    <span class="chip" data-res="1920x1080">1080p</span>
    <span class="chip on" id="micChip">带上麦克风</span>
  </div>
  <div class="row">
    <button class="primary" id="startBtn">开启摄像头</button>
  </div>
  <div class="state" style="margin-top:10px"><span class="dot" id="linkDot"></span><span id="linkState">未连接电脑</span></div>
  <div class="hint" id="deskState" style="margin-top:4px;display:none"></div>
  <div class="state" id="recState" style="margin-top:8px;display:none"><span class="dot" id="recDot" style="background:#ff3b30"></span><span class="rec" id="recText">电脑正在录制</span></div>
  <div class="meter" id="micMeter" style="display:none" title="手机麦克风的音量：说话时该有明显的起伏"><i></i></div>
  <div class="hint" id="micHint" style="display:none;margin-top:4px">这条是手机麦克风的音量：平着不动说明没声，贴顶说明离得太近</div>
  <div class="row" id="linkRow" style="display:none">
    <button class="danger" id="disconnectBtn">断开连接</button>
  </div>
</div>

<div class="card hint">
  <b>第一次打开会提示「此网站证书不受信任」</b>，这是本机自签证书，属于正常现象：<br/>
  · iPhone：点「显示详细信息」→「访问此网站」→ 再点一次「继续访问」。<br/>
  · iPhone 若一直提示，把证书装成描述文件：Safari 打开本页 → 弹窗选「允许」下载 → 设置 → 通用 → VPN与设备管理 → 安装 → 设置 → 通用 → 关于本机 → 证书信任设置 → 打开开关。<br/>
  · Android / Chrome：点「高级」→「继续前往（不安全）」。<br/>
  · 热点场景：电脑连上手机热点后，电脑上会显示新的地址，用新地址重新打开本页即可。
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
