// ==UserScript==
// @name         QRScanner · 二维码扫描
// @namespace    https://github.com/qqq1942
// @version      1.1.1
// @description  Chrome / Edge / Firefox 油猴通用二维码扫描（ZXing-WASM + jsQR 离线双引擎）：悬停二维码浮现扫码按钮、Alt+右键秒扫、支持彩色圆点艺术码、Ctrl+V 粘贴截图与跨站历史记录。
// @author       qqq1942
// @license      MIT
// @homepageURL  https://github.com/qqq1942/QRScanner-Userscript
// @supportURL   https://github.com/qqq1942/QRScanner-Userscript/issues
// @match        *://*/*
// @run-at       document-idle
// @require      https://cdn.jsdelivr.net/npm/zxing-wasm@2.2.1/dist/iife/reader/index.js
// @require      https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js
// @resource     zxingWasm https://cdn.jsdelivr.net/npm/zxing-wasm@2.2.1/dist/reader/zxing_reader.wasm
// @grant        GM_xmlhttpRequest
// @grant        GM_getResourceURL
// @grant        GM_registerMenuCommand
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_setClipboard
// @grant        GM_openInTab
// @connect      *
// ==/UserScript==

(function () {
  "use strict";

  // 仅在顶层窗口运行 UI，避免 iframe 里重复弹卡片
  if (window.top !== window.self) return;

  const HISTORY_KEY = "qrscanner_tm_history_v1";
  const HOVER_BTN_KEY = "qrscanner_tm_hover_btn_v1";
  const MAX_HISTORY = 20;
  const WASM_FALLBACK_URL =
    "https://cdn.jsdelivr.net/npm/zxing-wasm@2.2.1/dist/reader/zxing_reader.wasm";

  const HOST_TOAST_ID = "__qr_tm_toast_host";
  const HOST_PANEL_ID = "__qr_tm_panel_host";
  const HOST_PICKER_ID = "__qr_tm_picker_host";
  const HOST_HOVER_ID = "__qr_tm_hover_host";

  function isHoverBtnEnabled() {
    return GM_getValue(HOVER_BTN_KEY, true) !== false;
  }

  function setHoverBtnEnabled(val) {
    GM_setValue(HOVER_BTN_KEY, !!val);
    if (!val) removeHost(HOST_HOVER_ID);
  }

  // ============================================================
  // 1. 历史记录与通用工具
  // ============================================================
  function getHistory() {
    try {
      const raw = GM_getValue(HISTORY_KEY, "[]");
      const list = typeof raw === "string" ? JSON.parse(raw) : raw;
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  function saveHistory(text, source) {
    const clean = String(text || "").trim();
    if (!clean) return;
    const list = getHistory().filter((it) => it.text !== clean);
    list.unshift({
      text: clean,
      source: source || "扫描",
      time: Date.now()
    });
    GM_setValue(HISTORY_KEY, JSON.stringify(list.slice(0, MAX_HISTORY)));
  }

  function clearHistory() {
    GM_setValue(HISTORY_KEY, "[]");
  }

  function isHttpUrl(text) {
    return /^https?:\/\/\S+$/i.test((text || "").trim());
  }

  function copyText(text) {
    try {
      GM_setClipboard(text, "text");
      return true;
    } catch (_) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(() => {});
        return true;
      }
      return false;
    }
  }

  function formatTime(ts) {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function gmFetchArrayBuffer(url) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "GET",
        url,
        responseType: "arraybuffer",
        timeout: 20000,
        onload: (res) => {
          if (res.status >= 200 && res.status < 300 && res.response) {
            resolve(res.response);
          } else {
            reject(new Error("HTTP " + res.status));
          }
        },
        onerror: () => reject(new Error("网络请求失败")),
        ontimeout: () => reject(new Error("请求超时"))
      });
    });
  }

  function gmFetchBlobOnce(url, headers) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "GET",
        url,
        headers: headers || {},
        responseType: "blob",
        timeout: 20000,
        onload: (res) => {
          if (res.status >= 200 && res.status < 300 && res.response) {
            resolve(res.response);
          } else {
            const err = new Error("拉取图片失败 (HTTP " + res.status + ")");
            err.status = res.status;
            reject(err);
          }
        },
        onerror: () => reject(new Error("拉取图片失败")),
        ontimeout: () => reject(new Error("拉取图片超时"))
      });
    });
  }

  async function gmFetchBlob(url) {
    if (url.startsWith("data:") || url.startsWith("blob:")) {
      const r = await fetch(url);
      return await r.blob();
    }

    // 针对防盗链图片依次尝试：1) 当前页面 Referer -> 2) 空 Referer -> 3) 图片源站 Referer
    const candidates = [{ Referer: location.href }, { Referer: "" }];
    try {
      const origin = new URL(url, location.href).origin + "/";
      if (origin !== location.href) {
        candidates.push({ Referer: origin });
      }
    } catch (_) {}

    let lastErr = null;
    for (const hdr of candidates) {
      try {
        return await gmFetchBlobOnce(url, hdr);
      } catch (err) {
        lastErr = err;
        if (err && err.status !== 403 && err.status !== 401 && err.status !== 400) {
          break;
        }
      }
    }
    throw lastErr || new Error("拉取图片失败");
  }

  function base64DataUrlToBytes(dataUrl) {
    const idx = dataUrl.indexOf(",");
    if (idx === -1) return null;
    const b64 = dataUrl.slice(idx + 1);
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      arr[i] = bin.charCodeAt(i);
    }
    return arr.buffer;
  }

  // ============================================================
  // 2. 双引擎离线解码核心（ZXing-WASM 主力 + 通道增强 + jsQR 兜底）
  // ============================================================
  let zxingInitPromise = null;

  async function ensureZXingReady() {
    if (typeof ZXingWASM === "undefined") return false;
    if (!zxingInitPromise) {
      zxingInitPromise = (async () => {
        try {
          let wasmBinary = null;
          try {
            const resUrl = await GM_getResourceURL("zxingWasm");
            if (typeof resUrl === "string" && resUrl.startsWith("data:")) {
              wasmBinary = base64DataUrlToBytes(resUrl);
            } else if (typeof resUrl === "string" && resUrl.length > 0) {
              const r = await fetch(resUrl);
              if (r.ok) wasmBinary = await r.arrayBuffer();
            }
          } catch (_) {}

          if (!wasmBinary) {
            wasmBinary = await gmFetchArrayBuffer(WASM_FALLBACK_URL);
          }

          await ZXingWASM.prepareZXingModule({
            overrides: { wasmBinary },
            fireImmediately: true
          });
          return true;
        } catch (err) {
          console.warn("[QRScanner] ZXing-WASM 不可用（可能受当前站 CSP 限制），已自动降级到 jsQR:", err);
          return false;
        }
      })();
    }
    return zxingInitPromise;
  }

  function drawWithQuietZone(source, sw, sh, targetW, targetH, pad) {
    const c = document.createElement("canvas");
    c.width = targetW + pad * 2;
    c.height = targetH + pad * 2;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingEnabled = targetW >= sw;
    ctx.drawImage(source, 0, 0, sw, sh, pad, pad, targetW, targetH);
    return c;
  }

  function buildChannelImageData(imgData, mode) {
    const src = imgData.data;
    const out = new Uint8ClampedArray(src.length);
    for (let i = 0; i < src.length; i += 4) {
      const r = src[i], g = src[i + 1], b = src[i + 2];
      let v;
      if (mode === "blue") v = b;
      else if (mode === "min") v = Math.min(r, g, b);
      else {
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        v = mx === 0 ? 255 : 255 - Math.round(((mx - mn) * 255) / mx);
      }
      out[i] = out[i + 1] = out[i + 2] = v;
      out[i + 3] = 255;
    }
    return { data: out, width: imgData.width, height: imgData.height };
  }

  async function tryZXingInput(input) {
    const ok = await ensureZXingReady();
    if (!ok) return null;
    try {
      const res = await ZXingWASM.readBarcodes(input, {
        tryHarder: true,
        tryRotate: true,
        tryInvert: true,
        tryDownscale: true,
        formats: ["QRCode", "MicroQRCode"]
      });
      if (res && res.length > 0 && res[0].text) {
        return res[0].text;
      }
    } catch (_) {}
    return null;
  }

  function tryJsQR(imgData) {
    if (typeof jsQR !== "function") return null;
    const res = jsQR(imgData.data, imgData.width, imgData.height, {
      inversionAttempts: "attemptBoth"
    });
    return res && res.data ? res.data : null;
  }

  async function decodeCanvas(canvas) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);

    let text = await tryZXingInput(imgData);
    if (text) return text;

    text = tryJsQR(imgData);
    if (text) return text;

    for (const mode of ["blue", "min", "sat_inv"]) {
      const ch = buildChannelImageData(imgData, mode);
      text = await tryZXingInput(ch);
      if (text) return text;
    }
    return null;
  }

  async function decodeBlob(blob) {
    // 1. 直接让 ZXing-WASM 解原始压缩图（对彩色渐变圆点艺术码最快最准）
    let text = await tryZXingInput(blob);
    if (text) return text;

    // 2. 转 Canvas 加白边与多尺度/通道增强重试
    const bitmap = await createImageBitmap(blob);
    try {
      const w = bitmap.width;
      const h = bitmap.height;
      const pad = 24;

      const base = drawWithQuietZone(bitmap, w, h, w, h, pad);
      text = await decodeCanvas(base);
      if (text) return text;

      const maxDim = Math.max(w, h);
      if (maxDim < 280) {
        const up = drawWithQuietZone(bitmap, w, h, w * 2, h * 2, pad);
        text = await decodeCanvas(up);
        if (text) return text;
      } else if (maxDim > 1600) {
        const sc = 1600 / maxDim;
        const sm = drawWithQuietZone(bitmap, w, h, Math.round(w * sc), Math.round(h * sc), pad);
        text = await decodeCanvas(sm);
        if (text) return text;
      }
    } finally {
      if (typeof bitmap.close === "function") bitmap.close();
    }
    return null;
  }

  async function decodeElement(el) {
    if (!el) throw new Error("未选中有效元素");

    // Canvas 直接读像素（无需网络请求）
    if (el.tagName === "CANVAS") {
      try {
        const blob = await new Promise((resolve) => el.toBlob(resolve, "image/png"));
        if (blob) {
          const text = await decodeBlob(blob);
          if (text) return text;
        }
      } catch (_) {}
      const padded = drawWithQuietZone(el, el.width, el.height, el.width, el.height, 24);
      return await decodeCanvas(padded);
    }

    // IMG 第 1 顺位：直接从页面已加载的图片内存画布读取（零网络请求，彻底免疫防盗链 403）
    if (el.tagName === "IMG") {
      if (el.complete && el.naturalWidth > 0 && el.naturalHeight > 0) {
        try {
          const directCanvas = drawWithQuietZone(
            el,
            el.naturalWidth,
            el.naturalHeight,
            el.naturalWidth,
            el.naturalHeight,
            24
          );
          // 先测试是否被跨域污染，不污染则直接本地解码
          const blob = await new Promise((resolve, reject) => {
            try {
              directCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/png");
            } catch (e) {
              reject(e);
            }
          });
          const directText = await decodeBlob(blob);
          if (directText) return directText;
        } catch (_) {
          // 跨域图片画布被污染时，自动回落到带 Referer 策略的 GM_xmlhttpRequest
        }
      }

      const src = el.currentSrc || el.src;
      if (!src) throw new Error("图片没有有效地址");
      const blob = await gmFetchBlob(src);
      return await decodeBlob(blob);
    }

    // SVG 或带 CSS background-image 的节点
    const bg = getComputedStyle(el).backgroundImage || "";
    const m = bg.match(/url\(["']?([^"')]+)["']?\)/i);
    if (m && m[1]) {
      const blob = await gmFetchBlob(m[1]);
      return await decodeBlob(blob);
    }

    throw new Error("当前点击元素不是图片或画布");
  }

  // ============================================================
  // 3. 页面右上角悬浮结果卡片（Shadow DOM 样式完全隔离）
  // ============================================================
  function removeHost(id) {
    const old = document.getElementById(id);
    if (old) old.remove();
  }

  function showResultToast({ ok, text, error, source }) {
    removeHost(HOST_TOAST_ID);

    const host = document.createElement("div");
    host.id = HOST_TOAST_ID;
    host.style.cssText = "position:fixed;top:18px;right:18px;z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "open" });

    const isUrl = ok && isHttpUrl(text);

    shadow.innerHTML = `
      <style>
        *{box-sizing:border-box;margin:0;padding:0}
        .card{
          width:348px;max-width:calc(100vw - 36px);background:#0f172a;color:#f1f5f9;
          border:1px solid ${ok ? "rgba(56,189,248,.6)" : "rgba(239,68,68,.55)"};
          border-radius:14px;padding:14px 16px;box-shadow:0 18px 46px rgba(0,0,0,.55);
          font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
          animation:in .16s ease-out;
        }
        @keyframes in{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:none}}
        .hd{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}
        .title{font-size:14px;font-weight:700;color:${ok ? "#7dd3fc" : "#fca5a5"}}
        .close{border:none;background:transparent;color:#94a3b8;font-size:16px;cursor:pointer;padding:2px 6px;border-radius:6px}
        .close:hover{background:#1e293b;color:#fff}
        .box{
          background:#1e293b;border:1px solid #334155;border-radius:9px;padding:10px 11px;
          font-size:13px;line-height:1.5;word-break:break-all;max-height:150px;overflow-y:auto;
          color:#e2e8f0;user-select:text;
        }
        .btns{display:flex;gap:8px;margin-top:11px;flex-wrap:wrap}
        .btn{
          flex:1;padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#1e293b;
          color:#f8fafc;font-size:12px;font-weight:600;cursor:pointer;text-align:center;
        }
        .btn:hover{border-color:#64748b}
        .btn-p{background:linear-gradient(135deg,#2563eb,#0ea5e9);border-color:transparent;color:#fff}
      </style>
      <div class="card">
        <div class="hd">
          <div class="title">${ok ? "✅ " + (source || "识别成功") : "⚠️ 识别提示"}</div>
          <button class="close" id="btnClose">✕</button>
        </div>
        <div class="box" id="box"></div>
        <div class="btns" id="btns"></div>
      </div>
    `;

    shadow.getElementById("box").textContent = ok ? text : (error || "未识别到二维码");
    shadow.getElementById("btnClose").addEventListener("click", () => host.remove());

    const btns = shadow.getElementById("btns");
    if (ok) {
      const btnCopy = document.createElement("button");
      btnCopy.className = "btn btn-p";
      btnCopy.textContent = "📋 复制内容";
      btnCopy.addEventListener("click", () => {
        copyText(text);
        btnCopy.textContent = "✅ 已复制";
        setTimeout(() => { btnCopy.textContent = "📋 复制内容"; }, 1600);
      });
      btns.appendChild(btnCopy);

      if (isUrl) {
        const btnOpen = document.createElement("button");
        btnOpen.className = "btn";
        btnOpen.textContent = "🔗 打开链接";
        btnOpen.addEventListener("click", () => GM_openInTab(text.trim(), { active: true }));
        btns.appendChild(btnOpen);
      }
    } else {
      const btnPanel = document.createElement("button");
      btnPanel.className = "btn btn-p";
      btnPanel.textContent = "🖼️ 改用粘贴 / 上传图片识别";
      btnPanel.addEventListener("click", () => {
        host.remove();
        openScannerPanel();
      });
      btns.appendChild(btnPanel);
    }

    document.documentElement.appendChild(host);
  }

  // ============================================================
  // 4. 点选网页图片 / Canvas 模式（Alt+Shift+Q）
  // ============================================================
  function startElementPicker() {
    removeHost(HOST_PICKER_ID);
    removeHost(HOST_PANEL_ID);

    const host = document.createElement("div");
    host.id = HOST_PICKER_ID;
    host.style.cssText = "position:fixed;inset:0;z-index:2147483646;pointer-events:none;";
    const shadow = host.attachShadow({ mode: "open" });

    shadow.innerHTML = `
      <style>
        .tip{
          position:fixed;top:18px;left:50%;transform:translateX(-50%);
          background:rgba(15,23,42,.95);color:#f1f5f9;border:1px solid rgba(56,189,248,.6);
          padding:9px 18px;border-radius:999px;font-size:13px;font-weight:600;
          box-shadow:0 10px 28px rgba(0,0,0,.45);
          font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
        }
        .hl{
          position:fixed;display:none;border:2.5px solid #38bdf8;border-radius:6px;
          background:rgba(56,189,248,.16);box-shadow:0 0 0 2px rgba(15,23,42,.6);
          transition:all .06s ease-out;
        }
      </style>
      <div class="tip">🎯 移动鼠标点击要扫描的二维码图片 / Canvas · 按 ESC 或右键取消</div>
      <div class="hl" id="hl"></div>
    `;
    document.documentElement.appendChild(host);
    const hl = shadow.getElementById("hl");

    let currentTarget = null;

    function findScannable(node) {
      let cur = node;
      while (cur && cur !== document.documentElement) {
        if (cur.tagName === "IMG" || cur.tagName === "CANVAS") return cur;
        const bg = getComputedStyle(cur).backgroundImage || "";
        if (bg.includes("url(")) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    function cleanup() {
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("contextmenu", onCancel, true);
      document.removeEventListener("keydown", onKey, true);
      host.remove();
    }

    function onMove(e) {
      const target = findScannable(e.target);
      currentTarget = target;
      if (!target) {
        hl.style.display = "none";
        return;
      }
      const r = target.getBoundingClientRect();
      hl.style.display = "block";
      hl.style.left = r.left + "px";
      hl.style.top = r.top + "px";
      hl.style.width = r.width + "px";
      hl.style.height = r.height + "px";
    }

    async function onClick(e) {
      e.preventDefault();
      e.stopPropagation();
      const target = findScannable(e.target) || currentTarget;
      cleanup();
      if (!target) {
        showResultToast({ ok: false, error: "你点击的位置不是图片或二维码画布，请重试。" });
        return;
      }
      await scanSingleElement(target, "点选图片识别");
    }

    function onCancel(e) {
      e.preventDefault();
      cleanup();
    }

    function onKey(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        cleanup();
      }
    }

    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("contextmenu", onCancel, true);
    document.addEventListener("keydown", onKey, true);
  }

  async function scanSingleElement(el, sourceLabel) {
    showResultToast({ ok: false, error: "⏳ 正在本地离线解码中…" });
    try {
      const text = await decodeElement(el);
      if (text) {
        saveHistory(text, sourceLabel);
        showResultToast({ ok: true, text, source: sourceLabel });
      } else {
        showResultToast({ ok: false, error: "未在此图片中识别到二维码。" });
      }
    } catch (err) {
      showResultToast({ ok: false, error: err && err.message ? err.message : String(err) });
    }
  }

  // ============================================================
  // 5. 自动扫描当前页面可视区域内的所有图片与 Canvas
  // ============================================================
  async function scanVisiblePageElements() {
    showResultToast({ ok: false, error: "⏳ 正在扫描当前页面中的图片与画布…" });
    const candidates = Array.from(document.querySelectorAll("img, canvas")).filter((el) => {
      const r = el.getBoundingClientRect();
      const inView = r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
      return inView && r.width >= 48 && r.height >= 48;
    });

    // 优先扫正方形/接近正方形的元素（二维码大多宽高比接近 1:1）
    candidates.sort((a, b) => {
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      const diffA = Math.abs(ra.width / ra.height - 1);
      const diffB = Math.abs(rb.width / rb.height - 1);
      return diffA - diffB;
    });

    for (const el of candidates.slice(0, 25)) {
      try {
        const text = await decodeElement(el);
        if (text) {
          saveHistory(text, "自动扫全页");
          showResultToast({ ok: true, text, source: "当前页面识别" });
          return;
        }
      } catch (_) {}
    }

    showResultToast({
      ok: false,
      error: `已扫描页面可视区域 ${Math.min(candidates.length, 25)} 张图片，未检测到二维码。可尝试「点选图片」或截图后按 Alt+Shift+S 粘贴识别。`
    });
  }

  // ============================================================
  // 6. 扫描控制面板（Ctrl+V 粘贴 / 拖拽 / 上传 / 历史记录）
  // ============================================================
  function openScannerPanel() {
    removeHost(HOST_PANEL_ID);

    const host = document.createElement("div");
    host.id = HOST_PANEL_ID;
    host.style.cssText = "position:fixed;inset:0;z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "open" });

    shadow.innerHTML = `
      <style>
        *{box-sizing:border-box;margin:0;padding:0}
        .mask{
          position:fixed;inset:0;background:rgba(6,10,20,.62);backdrop-filter:blur(4px);
          display:flex;align-items:center;justify-content:center;padding:16px;
          font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
        }
        .card{
          width:410px;max-width:100%;max-height:86vh;display:flex;flex-direction:column;
          background:#0f172a;color:#f1f5f9;border:1px solid #334155;border-radius:16px;
          box-shadow:0 24px 60px rgba(0,0,0,.6);overflow:hidden;
        }
        .hd{
          display:flex;align-items:center;justify-content:space-between;padding:14px 16px;
          border-bottom:1px solid #1e293b;background:#131d33;
        }
        .title{font-size:15px;font-weight:700}
        .sub{font-size:11px;color:#94a3b8;margin-top:2px}
        .close{border:none;background:transparent;color:#94a3b8;font-size:16px;cursor:pointer;padding:4px 8px;border-radius:6px}
        .close:hover{background:#1e293b;color:#fff}
        .bd{padding:14px 16px;overflow-y:auto}
        .grid{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin-bottom:12px}
        .btn{
          padding:9px 10px;border-radius:10px;border:1px solid #334155;background:#1e293b;
          color:#f8fafc;font-size:12.5px;font-weight:600;cursor:pointer;
        }
        .btn:hover{border-color:#38bdf8}
        .btn-p{background:linear-gradient(135deg,#2563eb,#0ea5e9);border-color:transparent;color:#fff}
        .drop{
          border:1.5px dashed #3b527a;border-radius:11px;background:#131c31;padding:16px 12px;
          text-align:center;cursor:pointer;margin-bottom:12px;
        }
        .drop:hover,.drop.over{border-color:#38bdf8;background:rgba(56,189,248,.1)}
        .drop-t{font-size:13px;font-weight:600;color:#dbeafe}
        .drop-s{font-size:11px;color:#94a3b8;margin-top:4px}
        .res{
          background:#131c31;border:1px solid rgba(56,189,248,.45);border-radius:10px;
          padding:10px 12px;margin-bottom:12px;display:none;
        }
        .res.err{border-color:rgba(239,68,68,.5)}
        .res-t{font-size:12px;font-weight:700;color:#7dd3fc;margin-bottom:6px}
        .res.err .res-t{color:#fca5a5}
        .res-c{
          background:#0b1120;border:1px solid #263450;border-radius:8px;padding:8px 10px;
          font-size:12.5px;word-break:break-all;max-height:100px;overflow-y:auto;user-select:text;
        }
        .res-ops{display:flex;gap:8px;margin-top:8px}
        .sec-hd{display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#94a3b8;margin-bottom:6px}
        .link{border:none;background:transparent;color:#94a3b8;font-size:11.5px;cursor:pointer}
        .link:hover{color:#fca5a5}
        .hlist{display:flex;flex-direction:column;gap:6px;max-height:190px;overflow-y:auto}
        .hitem{background:#131c31;border:1px solid #263450;border-radius:9px;padding:8px 10px}
        .htext{font-size:12px;word-break:break-all;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
        .hfoot{display:flex;justify-content:space-between;margin-top:5px;font-size:11px;color:#94a3b8}
        .hops{display:flex;gap:8px}
        .hop{border:none;background:transparent;color:#7dd3fc;font-size:11px;cursor:pointer}
        .hop:hover{text-decoration:underline}
        .empty{text-align:center;padding:16px;color:#64748b;font-size:12px;background:#131c31;border-radius:9px}
        .tip-foot{margin-top:10px;font-size:11px;color:#64748b;text-align:center}
      </style>
      <div class="mask" id="mask">
        <div class="card">
          <div class="hd">
            <div>
              <div class="title">⚡ QRScanner 油猴离线二维码扫描</div>
              <div class="sub">ZXing-WASM 双引擎 · 支持彩色圆点艺术码</div>
            </div>
            <button class="close" id="btnClose">✕</button>
          </div>
          <div class="bd">
            <div class="grid">
              <button class="btn btn-p" id="btnPick">🎯 点选网页图片</button>
              <button class="btn" id="btnScanAll">🔍 扫描全页图片</button>
            </div>
            <div class="drop" id="drop">
              <div class="drop-t">🖼️ 点击选图 / 拖拽图片 / 按 Ctrl+V 粘贴截图</div>
              <div class="drop-s">全本地离线解码，绝不上传任何图片</div>
              <input type="file" id="fileInput" accept="image/*" hidden>
            </div>
            <div class="res" id="resBox">
              <div class="res-t" id="resTitle"></div>
              <div class="res-c" id="resContent"></div>
              <div class="res-ops" id="resOps"></div>
            </div>
            <div class="sec-hd">
              <span>🕒 跨站扫描历史</span>
              <div style="display:flex;gap:10px;align-items:center">
                <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;color:#cbd5e1;font-size:11.5px">
                  <input type="checkbox" id="chkHover" style="accent-color:#38bdf8"> 悬停扫码按钮
                </label>
                <button class="link" id="btnClear">清空</button>
              </div>
            </div>
            <div class="hlist" id="hlist"></div>
            <div class="tip-foot">悬停图片点「扫码」 · Alt+右键图片秒扫 · Alt+Shift+Q 点选 · Alt+Shift+E 面板</div>
          </div>
        </div>
      </div>
    `;

    document.documentElement.appendChild(host);

    const mask = shadow.getElementById("mask");
    const drop = shadow.getElementById("drop");
    const fileInput = shadow.getElementById("fileInput");
    const resBox = shadow.getElementById("resBox");
    const resTitle = shadow.getElementById("resTitle");
    const resContent = shadow.getElementById("resContent");
    const resOps = shadow.getElementById("resOps");
    const hlist = shadow.getElementById("hlist");

    function closePanel() {
      window.removeEventListener("paste", onPaste, true);
      window.removeEventListener("keydown", onEsc, true);
      host.remove();
    }

    function showPanelResult(ok, msg, badge) {
      resBox.style.display = "block";
      resBox.classList.toggle("err", !ok);
      resTitle.textContent = ok ? `✅ 识别成功（${badge}）` : `⚠️ ${badge || "提示"}`;
      resContent.textContent = msg;
      resOps.innerHTML = "";
      if (ok) {
        const bCopy = document.createElement("button");
        bCopy.className = "btn btn-p";
        bCopy.style.flex = "1";
        bCopy.textContent = "📋 复制内容";
        bCopy.addEventListener("click", () => {
          copyText(msg);
          bCopy.textContent = "✅ 已复制";
          setTimeout(() => { bCopy.textContent = "📋 复制内容"; }, 1500);
        });
        resOps.appendChild(bCopy);

        if (isHttpUrl(msg)) {
          const bOpen = document.createElement("button");
          bOpen.className = "btn";
          bOpen.style.flex = "1";
          bOpen.textContent = "🔗 打开链接";
          bOpen.addEventListener("click", () => GM_openInTab(msg.trim(), { active: true }));
          resOps.appendChild(bOpen);
        }
      }
    }

    function renderHistory() {
      const list = getHistory();
      hlist.innerHTML = "";
      if (!list.length) {
        const em = document.createElement("div");
        em.className = "empty";
        em.textContent = "暂无历史记录";
        hlist.appendChild(em);
        return;
      }
      for (const item of list) {
        const row = document.createElement("div");
        row.className = "hitem";
        const tx = document.createElement("div");
        tx.className = "htext";
        tx.textContent = item.text;
        tx.title = item.text;

        const ft = document.createElement("div");
        ft.className = "hfoot";
        const mt = document.createElement("span");
        mt.textContent = `${item.source || "扫描"} · ${formatTime(item.time)}`;

        const ops = document.createElement("div");
        ops.className = "hops";
        const cBtn = document.createElement("button");
        cBtn.className = "hop";
        cBtn.textContent = "复制";
        cBtn.addEventListener("click", () => {
          copyText(item.text);
          cBtn.textContent = "已复制";
          setTimeout(() => { cBtn.textContent = "复制"; }, 1300);
        });
        ops.appendChild(cBtn);

        if (isHttpUrl(item.text)) {
          const oBtn = document.createElement("button");
          oBtn.className = "hop";
          oBtn.textContent = "打开";
          oBtn.addEventListener("click", () => GM_openInTab(item.text.trim(), { active: true }));
          ops.appendChild(oBtn);
        }

        ft.appendChild(mt);
        ft.appendChild(ops);
        row.appendChild(tx);
        row.appendChild(ft);
        hlist.appendChild(row);
      }
    }

    async function handleBlob(blob, label) {
      showPanelResult(false, "正在本地离线解码…", "识别中");
      resBox.classList.remove("err");
      try {
        const text = await decodeBlob(blob);
        if (text) {
          saveHistory(text, label);
          showPanelResult(true, text, label);
          renderHistory();
        } else {
          showPanelResult(false, "未能从此图片中识别出二维码。", "未识别");
        }
      } catch (err) {
        showPanelResult(false, err && err.message ? err.message : String(err), "解码出错");
      }
    }

    function onPaste(e) {
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (const it of items) {
        if (it.type && it.type.startsWith("image/")) {
          const blob = it.getAsFile();
          if (blob) {
            e.preventDefault();
            handleBlob(blob, "剪贴板粘贴");
            return;
          }
        }
      }
    }

    function onEsc(e) {
      if (e.key === "Escape") closePanel();
    }

    mask.addEventListener("click", (e) => {
      if (e.target === mask) closePanel();
    });
    shadow.getElementById("btnClose").addEventListener("click", closePanel);
    shadow.getElementById("btnPick").addEventListener("click", () => {
      closePanel();
      startElementPicker();
    });
    shadow.getElementById("btnScanAll").addEventListener("click", () => {
      closePanel();
      scanVisiblePageElements();
    });
    shadow.getElementById("btnClear").addEventListener("click", () => {
      clearHistory();
      renderHistory();
    });

    const chkHover = shadow.getElementById("chkHover");
    chkHover.checked = isHoverBtnEnabled();
    chkHover.addEventListener("change", () => {
      setHoverBtnEnabled(chkHover.checked);
    });

    drop.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      if (fileInput.files && fileInput.files[0]) {
        handleBlob(fileInput.files[0], "本地图片");
        fileInput.value = "";
      }
    });
    drop.addEventListener("dragover", (e) => {
      e.preventDefault();
      drop.classList.add("over");
    });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (e) => {
      e.preventDefault();
      drop.classList.remove("over");
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file && file.type.startsWith("image/")) {
        handleBlob(file, "拖拽图片");
      }
    });

    window.addEventListener("paste", onPaste, true);
    window.addEventListener("keydown", onEsc, true);
    renderHistory();
  }

  // ============================================================
  // 7. 鼠标悬停疑似二维码图片时自动浮现小巧「🔍 扫码」按钮（免翻右键菜单）
  // ============================================================
  let hoverTarget = null;
  let hoverHideTimer = null;

  function isLikelyQrElement(el) {
    if (!el || (el.tagName !== "IMG" && el.tagName !== "CANVAS")) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 80 || r.height < 80 || r.width > 680 || r.height > 680) return false;
    const ratio = r.width / r.height;
    return ratio >= 0.65 && ratio <= 1.55;
  }

  function showHoverScanButton(el) {
    if (!isHoverBtnEnabled()) return;
    if (document.getElementById(HOST_PICKER_ID) || document.getElementById(HOST_PANEL_ID)) return;

    clearTimeout(hoverHideTimer);
    hoverTarget = el;

    let host = document.getElementById(HOST_HOVER_ID);
    let btn;
    if (!host) {
      host = document.createElement("div");
      host.id = HOST_HOVER_ID;
      host.style.cssText = "position:fixed;z-index:2147483645;";
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = `
        <style>
          .fab{
            display:inline-flex;align-items:center;gap:4px;padding:4px 9px;border-radius:999px;
            border:1px solid rgba(56,189,248,.75);background:rgba(15,23,42,.88);color:#e0f2fe;
            font-size:12px;font-weight:600;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.4);
            backdrop-filter:blur(6px);transition:transform .12s,background .12s;
            font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
          }
          .fab:hover{background:#0284c7;color:#fff;transform:scale(1.04)}
        </style>
        <button class="fab" id="fab" type="button">🔍 扫码</button>
      `;
      btn = shadow.getElementById("fab");
      host.addEventListener("mouseenter", () => clearTimeout(hoverHideTimer));
      host.addEventListener("mouseleave", scheduleHideHover);
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const target = hoverTarget;
        removeHost(HOST_HOVER_ID);
        if (target) scanSingleElement(target, "悬停一键识别");
      });
      document.documentElement.appendChild(host);
    }

    const r = el.getBoundingClientRect();
    const top = Math.max(6, Math.min(window.innerHeight - 36, r.top + 8));
    const left = Math.max(6, Math.min(window.innerWidth - 78, r.right - 72));
    host.style.top = top + "px";
    host.style.left = left + "px";
  }

  function scheduleHideHover() {
    clearTimeout(hoverHideTimer);
    hoverHideTimer = setTimeout(() => {
      removeHost(HOST_HOVER_ID);
      hoverTarget = null;
    }, 320);
  }

  document.addEventListener(
    "mouseover",
    (e) => {
      if (!isHoverBtnEnabled()) return;
      const t = e.target;
      if (t && (t.tagName === "IMG" || t.tagName === "CANVAS") && isLikelyQrElement(t)) {
        showHoverScanButton(t);
      }
    },
    true
  );

  document.addEventListener(
    "mouseout",
    (e) => {
      if (hoverTarget && e.target === hoverTarget) {
        scheduleHideHover();
      }
    },
    true
  );

  window.addEventListener("scroll", () => removeHost(HOST_HOVER_ID), { passive: true });

  // ============================================================
  // 8. 精简油猴菜单（仅 1 项）+ 全局快捷键 + Alt+右键秒扫
  // ============================================================
  if (typeof GM_registerMenuCommand === "function") {
    GM_registerMenuCommand("⚡ 打开 QRScanner 面板 (Alt+Shift+E)", openScannerPanel);
  }

  // 全局快捷键：Alt+Shift+Q 点选图片；Alt+Shift+E 打开面板（避开 Edge Alt+Shift+S）
  window.addEventListener("keydown", (e) => {
    if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
    const key = (e.key || "").toUpperCase();
    if (key === "Q") {
      e.preventDefault();
      startElementPicker();
    } else if (key === "E") {
      e.preventDefault();
      openScannerPanel();
    }
  });

  // 快捷手势：按住 Alt + 右键点击网页任意图片/Canvas 直接秒扫
  window.addEventListener(
    "contextmenu",
    (e) => {
      if (!e.altKey) return;
      let cur = e.target;
      let hit = null;
      while (cur && cur !== document.documentElement) {
        if (cur.tagName === "IMG" || cur.tagName === "CANVAS") {
          hit = cur;
          break;
        }
        cur = cur.parentElement;
      }
      if (hit) {
        e.preventDefault();
        e.stopPropagation();
        scanSingleElement(hit, "Alt+右键秒扫");
      }
    },
    true
  );
})();
