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
  .video { width:100%; aspect-ratio:3/4; background:#000; border-radius:12px; object-fit:cover; display:block; }
  .row { display:flex; gap:8px; margin-top:10px; }
  button { flex:1; border:1px solid var(--line); background:#243049; color:var(--ink); border-radius:12px; padding:12px 10px; font-size:15px; font-weight:600; }
  button.primary { background:var(--blue); border-color:var(--blue); color:#fff; }
  button:disabled { opacity:.45; }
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
  <video id="preview" class="video" autoplay playsinline muted></video>
  <div class="chips">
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
  // 信令走普通 HTTPS 长轮询：POST 发、GET 收。手机浏览器连 wss 到自签证书的主机
  // 有时静默失败（页面照样显示「已就绪」，电脑却什么也没收到），HTTPS 请求则一直通。
  var linkConnected = false, polling = false;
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

  function stopStream() {
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
  }

  async function start() {
    $("startBtn").disabled = true;
    $("startBtn").textContent = "正在开启…";
    stopStream();
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: withMic ? { echoCancellation: true, noiseSuppression: true } : false,
        video: { facingMode: camera, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } }
      });
      var size = res.split("x");
      var track = stream.getVideoTracks()[0];
      if (track) {
        try { await track.applyConstraints({ width: { ideal: Number(size[0]) }, height: { ideal: Number(size[1]) } }); } catch (e) {}
      }
      $("preview").srcObject = stream;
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
  $("startBtn").onclick = start;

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
      if (state === "connected") setLink("已连上电脑 · 正在传输画面", true);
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
        if (!linkConnected) {
          linkConnected = true;
          $("pairCard").style.display = "none";
          $("pairState").textContent = "已配对";
          setLink(started ? "已就绪，等待电脑接收" : "已配对，请开启摄像头", true);
        }
        (list || []).forEach(handle);
        poll();
      })
      .catch(function () {
        polling = false;
        if (!linkConnected) setLink("连接电脑失败：检查配对码与网络", false);
        else setLink("与电脑的连接中断了，正在重试…", false);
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
