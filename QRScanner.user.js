// ==UserScript==
// @name         QRScanner · 二维码扫描
// @namespace    https://github.com/qqq1942
// @version      1.2.1
// @description  Chrome / Edge / Firefox 油猴通用二维码扫描（ZXing-WASM + 增强版 jsQR 双引擎）：支持浏览器右键菜单扫描、悬停智能显隐、指定网站禁用规则、CSP sandbox/严苛策略兼容、彩色圆点艺术码识别、遮罩层穿透、SVG 与 iframe 扫码、Ctrl+V 粘贴截图与跨站历史记录。
// @author       qqq1942
// @license      MIT
// @homepageURL  https://github.com/qqq1942/QRScanner-Userscript
// @supportURL   https://github.com/qqq1942/QRScanner-Userscript/issues
// @match        *://*/*
// @run-at       document-idle
// @sandbox      DOM
// @require      https://cdn.jsdelivr.net/npm/zxing-wasm@2.2.1/dist/iife/reader/index.js
// @require      https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js
// @resource     zxingWasm https://cdn.jsdelivr.net/npm/zxing-wasm@2.2.1/dist/reader/zxing_reader.wasm
// @grant        GM_xmlhttpRequest
// @grant        GM_getResourceURL
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_setClipboard
// @grant        GM_openInTab
// @connect      *
// ==/UserScript==

(function () {
  "use strict";

  const IS_TOP_WINDOW = window.top === window.self;
  const FRAME_ID = "qrs_" + Math.random().toString(36).slice(2, 10);
  const MSG_TAG = "__qrscanner_tm_v12__";

  const HISTORY_KEY = "qrscanner_tm_history_v1";
  const HOVER_BTN_KEY = "qrscanner_tm_hover_btn_v1"; // 旧版开关（向后兼容读取）
  const HOVER_MODE_KEY = "qrscanner_tm_hover_mode_v2"; // smart | whitelist | off
  const DISABLED_SITES_KEY = "qrscanner_tm_disabled_sites_v1";
  const HOVER_WHITELIST_KEY = "qrscanner_tm_hover_whitelist_v1";
  const MAX_HISTORY = 20;
  const CONTEXT_TARGET_TTL_MS = 30000;
  const HOVER_DELAY_MS = 200;
  const WASM_FALLBACK_URL =
    "https://cdn.jsdelivr.net/npm/zxing-wasm@2.2.1/dist/reader/zxing_reader.wasm";

  const HOST_TOAST_ID = "__qr_tm_toast_host";
  const HOST_PANEL_ID = "__qr_tm_panel_host";
  const HOST_PICKER_ID = "__qr_tm_picker_host";
  const HOST_HOVER_ID = "__qr_tm_hover_host";
  const OWN_HOST_IDS = new Set([HOST_TOAST_ID, HOST_PANEL_ID, HOST_PICKER_ID, HOST_HOVER_ID]);

  // ============================================================
  // 1. 站点规则、悬停模式与通用工具
  // ============================================================
  function getCurrentHost() {
    let h = (location && location.hostname ? location.hostname : "").toLowerCase();
    if (!h && location && location.href) {
      try {
        h = new URL(location.href).hostname.toLowerCase();
      } catch (_) {}
    }
    return h;
  }

  function getCurrentPathname() {
    if (location && typeof location.pathname === "string" && location.pathname) {
      return location.pathname.toLowerCase();
    }
    if (location && location.href) {
      try {
        return new URL(location.href).pathname.toLowerCase();
      } catch (_) {}
    }
    return "/";
  }

  function normalizeRule(raw) {
    let s = String(raw || "").trim().toLowerCase();
    if (!s || s.startsWith("#")) return "";
    s = s.replace(/^https?:\/\//i, "");
    // 去掉查询参数与哈希
    const qIdx = s.search(/[?#]/);
    if (qIdx !== -1) s = s.slice(0, qIdx);
    // 去掉末尾多余斜杠
    s = s.replace(/\/+$/, "");
    return s.trim();
  }

  function parseRulesText(text) {
    const out = [];
    const seen = new Set();
    const parts = String(text || "").split(/[\r\n,，]+/);
    for (const part of parts) {
      const rule = normalizeRule(part);
      if (rule && !seen.has(rule)) {
        seen.add(rule);
        out.push(rule);
      }
    }
    return out;
  }

  function escapeRegexChar(str) {
    return str.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }

  function matchSiteRule(rule, host, pathname) {
    const r = normalizeRule(rule);
    if (!r) return false;
    const h = String(host || "").trim().toLowerCase();
    if (!h) return false;
    let p = String(pathname || "/").trim().toLowerCase();
    if (!p.startsWith("/")) p = "/" + p;

    // 含路径规则：匹配 host + pathname
    if (r.includes("/")) {
      const target = (h + p).replace(/\/+$/, "") || h;
      if (r.includes("*")) {
        const pattern = "^" + escapeRegexChar(r).replace(/\*/g, ".*") + "(?:\\/.*)?$";
        return new RegExp(pattern, "i").test(target);
      }
      return target === r || target.startsWith(r + "/");
    }

    // 含通配符域名规则（如 *.taobao.com）
    if (r.includes("*")) {
      if (r.startsWith("*.")) {
        const base = r.slice(2);
        return h === base || h.endsWith("." + base);
      }
      const pattern = "^" + escapeRegexChar(r).replace(/\*/g, ".*") + "$";
      return new RegExp(pattern, "i").test(h);
    }

    // 普通域名规则：精确匹配或匹配子域名
    return h === r || h.endsWith("." + r);
  }

  function getSiteRules(key) {
    try {
      const raw = GM_getValue(key, "[]");
      const list = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!Array.isArray(list)) return [];
      const out = [];
      const seen = new Set();
      for (const item of list) {
        const r = normalizeRule(item);
        if (r && !seen.has(r)) {
          seen.add(r);
          out.push(r);
        }
      }
      return out;
    } catch (_) {
      return [];
    }
  }

  function setSiteRules(key, rules) {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(rules) ? rules : []) {
      const r = normalizeRule(item);
      if (r && !seen.has(r)) {
        seen.add(r);
        out.push(r);
      }
    }
    GM_setValue(key, JSON.stringify(out));
    return out;
  }

  function getDisabledSites() {
    return getSiteRules(DISABLED_SITES_KEY);
  }

  function setDisabledSites(rules) {
    const saved = setSiteRules(DISABLED_SITES_KEY, rules);
    if (isCurrentSiteDisabled()) {
      removeHoverUi();
    }
    refreshMenuCommands();
    return saved;
  }

  function getHoverWhitelist() {
    return getSiteRules(HOVER_WHITELIST_KEY);
  }

  function setHoverWhitelist(rules) {
    return setSiteRules(HOVER_WHITELIST_KEY, rules);
  }

  function isSiteDisabled(host, pathname) {
    const rules = getDisabledSites();
    for (const rule of rules) {
      if (matchSiteRule(rule, host, pathname)) return true;
    }
    return false;
  }

  function isCurrentSiteDisabled() {
    return isSiteDisabled(getCurrentHost(), getCurrentPathname());
  }

  function addDisabledSite(rule) {
    const r = normalizeRule(rule);
    if (!r) return getDisabledSites();
    const list = getDisabledSites();
    if (!list.includes(r)) {
      list.push(r);
    }
    return setDisabledSites(list);
  }

  function removeDisabledSite(rule) {
    const r = normalizeRule(rule);
    const list = getDisabledSites().filter((item) => item !== r);
    return setDisabledSites(list);
  }

  function toggleCurrentSiteDisabled() {
    const host = getCurrentHost();
    if (!host) return { disabled: false, host: "" };
    const pathname = getCurrentPathname();
    if (isSiteDisabled(host, pathname)) {
      const remaining = getDisabledSites().filter((r) => !matchSiteRule(r, host, pathname));
      setDisabledSites(remaining);
      return { disabled: false, host };
    }
    addDisabledSite(host);
    return { disabled: true, host };
  }

  function getHoverMode() {
    const saved = GM_getValue(HOVER_MODE_KEY, "");
    if (saved === "smart" || saved === "whitelist" || saved === "off") {
      return saved;
    }
    // 向后兼容旧版布尔开关
    if (GM_getValue(HOVER_BTN_KEY, true) === false) {
      return "off";
    }
    return "smart";
  }

  function setHoverMode(mode) {
    const valid = mode === "whitelist" || mode === "off" ? mode : "smart";
    GM_setValue(HOVER_MODE_KEY, valid);
    GM_setValue(HOVER_BTN_KEY, valid !== "off");
    if (!shouldShowHoverOnCurrentSite()) {
      removeHoverUi();
    }
    return valid;
  }

  function shouldShowHoverOnCurrentSite() {
    if (!IS_TOP_WINDOW) return false;
    if (isCurrentSiteDisabled()) return false;
    const mode = getHoverMode();
    if (mode === "off") return false;
    if (mode === "whitelist") {
      const host = getCurrentHost();
      const pathname = getCurrentPathname();
      return getHoverWhitelist().some((r) => matchSiteRule(r, host, pathname));
    }
    return true;
  }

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
  // 2. 双引擎离线解码核心（ZXing-WASM 主力 + 增强版 jsQR 兜底）
  // ============================================================
  let zxingInitPromise = null;
  let zxingCspBlocked = false;

  async function ensureZXingReady() {
    if (zxingCspBlocked || typeof ZXingWASM === "undefined") return false;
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
          const msg = String(err && (err.message || err));
          const isCsp =
            (typeof WebAssembly !== "undefined" &&
              typeof WebAssembly.CompileError === "function" &&
              err instanceof WebAssembly.CompileError) ||
            /csp|content security policy|disallowed|wasm-unsafe-eval|unsafe-eval/i.test(msg);
          if (isCsp) {
            zxingCspBlocked = true;
            console.warn("[QRScanner] ZXing-WASM 受当前站 CSP 限制，已切换至增强版 jsQR:", err);
          } else {
            // 临时网络/资源失败不永久锁死，允许下次扫码重试
            zxingInitPromise = null;
            console.warn("[QRScanner] ZXing-WASM 初始化失败，将在下次重试:", err);
          }
          return false;
        }
      })();
    }
    return zxingInitPromise;
  }

  function createImageDataSafe(data, width, height) {
    if (typeof ImageData === "function") {
      try {
        return new ImageData(data, width, height);
      } catch (_) {}
    }
    return { data, width, height };
  }

  function drawWithQuietZone(source, sw, sh, targetW, targetH, pad) {
    const c = document.createElement("canvas");
    c.width = targetW + pad * 2;
    c.height = targetH + pad * 2;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, c.width, c.height);
    // 缩小圆点艺术码时启用高质量平滑，让圆点与白缝融合以便 jsQR 识别
    ctx.imageSmoothingEnabled = true;
    if ("imageSmoothingQuality" in ctx) {
      ctx.imageSmoothingQuality = "high";
    }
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
    return createImageDataSafe(out, imgData.width, imgData.height);
  }

  // 3×3 暗像素膨胀（MinFilter）：填补彩色圆点艺术码之间的白缝
  function erodeDarkPixels3x3(imgData) {
    const w = imgData.width;
    const h = imgData.height;
    const src = imgData.data;
    const gray = new Uint8Array(w * h);

    for (let i = 0, p = 0; i < w * h; i++, p += 4) {
      gray[i] = Math.round(0.299 * src[p] + 0.587 * src[p + 1] + 0.114 * src[p + 2]);
    }

    const out = new Uint8ClampedArray(src.length);
    for (let y = 0; y < h; y++) {
      const y0 = y > 0 ? y - 1 : 0;
      const y1 = y < h - 1 ? y + 1 : h - 1;
      for (let x = 0; x < w; x++) {
        const x0 = x > 0 ? x - 1 : 0;
        const x1 = x < w - 1 ? x + 1 : w - 1;
        let mn = 255;
        for (let yy = y0; yy <= y1; yy++) {
          const row = yy * w;
          for (let xx = x0; xx <= x1; xx++) {
            const val = gray[row + xx];
            if (val < mn) mn = val;
          }
        }
        const p = (y * w + x) * 4;
        out[p] = out[p + 1] = out[p + 2] = mn;
        out[p + 3] = 255;
      }
    }
    return createImageDataSafe(out, w, h);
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

  async function decodeCanvas(canvas, opts = {}) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);

    // 1. 原图直接解码
    let text = await tryZXingInput(imgData);
    if (text) return text;

    text = tryJsQR(imgData);
    if (text) return text;

    // 2. 通道增强（同时喂给 ZXing 与 jsQR）
    let chMin = null;
    for (const mode of ["min", "blue", "sat_inv"]) {
      const ch = buildChannelImageData(imgData, mode);
      if (mode === "min") chMin = ch;
      text = await tryZXingInput(ch);
      if (text) return text;
      text = tryJsQR(ch);
      if (text) return text;
    }

    // 3. 3×3 暗像素膨胀（针对圆点艺术码，修复 CSP 禁 WASM 后无法解码）
    if (opts.tryMorph !== false && Math.max(canvas.width, canvas.height) <= 900) {
      const morphOrig = erodeDarkPixels3x3(imgData);
      text = tryJsQR(morphOrig);
      if (text) return text;
      text = await tryZXingInput(morphOrig);
      if (text) return text;

      if (chMin) {
        const morphMin = erodeDarkPixels3x3(chMin);
        text = tryJsQR(morphMin);
        if (text) return text;
        text = await tryZXingInput(morphMin);
        if (text) return text;
      }
    }
    return null;
  }

  async function decodeImageSource(source, w, h) {
    const pad = 24;
    if (!w || !h) return null;

    // 1) 原尺寸 + 白边
    const base = drawWithQuietZone(source, w, h, w, h, pad);
    let text = await decodeCanvas(base, { tryMorph: true });
    if (text) return text;

    // 2) 多尺度尝试（放大极小码 / 缩小超大码 / 降采样圆点艺术码）
    const maxDim = Math.max(w, h);
    if (maxDim < 280) {
      const up = drawWithQuietZone(source, w, h, w * 2, h * 2, pad);
      text = await decodeCanvas(up, { tryMorph: true });
      if (text) return text;
    }
    if (maxDim > 1600) {
      const sc = 1600 / maxDim;
      const sm = drawWithQuietZone(
        source,
        w,
        h,
        Math.max(1, Math.round(w * sc)),
        Math.max(1, Math.round(h * sc)),
        pad
      );
      text = await decodeCanvas(sm, { tryMorph: false });
      if (text) return text;
    }
    if (maxDim > 600) {
      const sc = 420 / maxDim;
      const mid = drawWithQuietZone(
        source,
        w,
        h,
        Math.max(1, Math.round(w * sc)),
        Math.max(1, Math.round(h * sc)),
        pad
      );
      text = await decodeCanvas(mid, { tryMorph: true });
      if (text) return text;
    }
    if (maxDim > 260) {
      const targetMax = Math.max(150, Math.min(220, Math.round(maxDim * 0.5)));
      const sc = targetMax / maxDim;
      const down = drawWithQuietZone(
        source,
        w,
        h,
        Math.max(1, Math.round(w * sc)),
        Math.max(1, Math.round(h * sc)),
        pad
      );
      text = await decodeCanvas(down, { tryMorph: false });
      if (text) return text;
    }
    return null;
  }

  function loadImageFromUrl(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("图片加载失败"));
      img.src = url;
    });
  }

  async function decodeBlob(blob) {
    // 1. 若 ZXing 未被 CSP 禁用，先直解原始压缩图（最快最准）
    if (!zxingCspBlocked) {
      const directText = await tryZXingInput(blob);
      if (directText) return directText;
    }

    // 2. 转 ImageBitmap / Image 后执行多尺度与通道/形态学增强
    if (typeof createImageBitmap === "function") {
      try {
        const bitmap = await createImageBitmap(blob);
        try {
          return await decodeImageSource(bitmap, bitmap.width, bitmap.height);
        } finally {
          if (typeof bitmap.close === "function") bitmap.close();
        }
      } catch (_) {}
    }

    const objUrl = URL.createObjectURL(blob);
    try {
      const img = await loadImageFromUrl(objUrl);
      return await decodeImageSource(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }

  async function decodeSvgElement(svgEl) {
    const clone = svgEl.cloneNode(true);
    if (!clone.getAttribute("xmlns")) {
      clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    }

    let w = 0;
    let h = 0;
    const rect = svgEl.getBoundingClientRect ? svgEl.getBoundingClientRect() : null;
    if (rect && rect.width > 0 && rect.height > 0) {
      w = rect.width;
      h = rect.height;
    } else if (svgEl.viewBox && svgEl.viewBox.baseVal && svgEl.viewBox.baseVal.width > 0) {
      w = svgEl.viewBox.baseVal.width;
      h = svgEl.viewBox.baseVal.height;
    } else {
      w = parseFloat(svgEl.getAttribute("width")) || 300;
      h = parseFloat(svgEl.getAttribute("height")) || 300;
    }

    const minSide = Math.min(w, h) || 300;
    if (minSide < 300) {
      const sc = 300 / minSide;
      w = Math.round(w * sc);
      h = Math.round(h * sc);
    } else {
      w = Math.round(w);
      h = Math.round(h);
    }

    clone.setAttribute("width", String(w));
    clone.setAttribute("height", String(h));

    const serializer = new XMLSerializer();
    const svgText = serializer.serializeToString(clone);
    const dataUrl = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgText);
    const img = await loadImageFromUrl(dataUrl);
    return await decodeImageSource(img, w, h);
  }

  async function decodeElement(el) {
    if (!el) throw new Error("未选中有效元素");

    // SVG 或其内部节点
    if (typeof SVGElement !== "undefined" && el instanceof SVGElement) {
      const svg = el.tagName.toLowerCase() === "svg" ? el : (el.closest ? el.closest("svg") : el);
      return await decodeSvgElement(svg || el);
    }
    if (el.tagName && el.tagName.toLowerCase() === "svg") {
      return await decodeSvgElement(el);
    }

    // Canvas 直接读像素（无需网络请求）
    if (el.tagName === "CANVAS") {
      if (!zxingCspBlocked && typeof el.toBlob === "function") {
        try {
          const blob = await new Promise((resolve) => el.toBlob(resolve, "image/png"));
          if (blob) {
            const text = await tryZXingInput(blob);
            if (text) return text;
          }
        } catch (_) {}
      }
      return await decodeImageSource(el, el.width, el.height);
    }

    // IMG 第 1 顺位：直接读取页面已加载像素（零网络请求，免疫防盗链 403）
    if (el.tagName === "IMG") {
      if (el.complete && el.naturalWidth > 0 && el.naturalHeight > 0) {
        let canReadLocally = false;
        try {
          const probe = document.createElement("canvas");
          probe.width = 1;
          probe.height = 1;
          const pctx = probe.getContext("2d", { willReadFrequently: true });
          pctx.drawImage(el, 0, 0, 1, 1);
          pctx.getImageData(0, 0, 1, 1);
          canReadLocally = true;
        } catch (_) {
          canReadLocally = false;
        }

        if (canReadLocally) {
          const directText = await decodeImageSource(el, el.naturalWidth, el.naturalHeight);
          if (directText) return directText;
          // 像素读取未污染但未解出时，不再重复下载原图
          return null;
        }
      }

      const src = el.currentSrc || el.src;
      if (!src) throw new Error("图片没有有效地址");
      const blob = await gmFetchBlob(src);
      return await decodeBlob(blob);
    }

    // 带 CSS background-image 的节点
    const bg = getComputedStyle(el).backgroundImage || "";
    const m = bg.match(/url\(["']?([^"')]+)["']?\)/i);
    if (m && m[1]) {
      const blob = await gmFetchBlob(m[1]);
      return await decodeBlob(blob);
    }

    throw new Error("当前点击元素不是图片、画布或 SVG");
  }

  // ============================================================
  // 3. 遮罩层穿透查找与疑似二维码判定（更克制的悬停策略）
  // ============================================================
  function isOwnUiNode(node) {
    let cur = node;
    while (cur) {
      if (cur.id && OWN_HOST_IDS.has(cur.id)) return true;
      cur = cur.parentNode || cur.host || null;
    }
    return false;
  }

  function extractBgUrl(el) {
    if (!el || el.nodeType !== 1) return "";
    try {
      const bg = getComputedStyle(el).backgroundImage || "";
      if (!bg || bg === "none" || !bg.includes("url(")) return "";
      const m = bg.match(/url\(["']?([^"')]+)["']?\)/i);
      return m && m[1] ? m[1] : "";
    } catch (_) {
      return "";
    }
  }

  function findScannableAtPoint(clientX, clientY) {
    let stack = [];
    if (typeof document.elementsFromPoint === "function") {
      try {
        stack = document.elementsFromPoint(clientX, clientY) || [];
      } catch (_) {}
    }

    let bgCandidate = null;
    for (const node of stack) {
      if (!node || node.nodeType !== 1) continue;
      if (isOwnUiNode(node)) continue;
      const tag = (node.tagName || "").toUpperCase();
      if (tag === "IMG" || tag === "CANVAS") {
        return node;
      }
      if (tag === "SVG" || (typeof SVGElement !== "undefined" && node instanceof SVGElement)) {
        const svg = tag === "SVG" ? node : (node.closest ? node.closest("svg") : node);
        if (svg && !isOwnUiNode(svg)) return svg;
      }
      if (!bgCandidate && extractBgUrl(node)) {
        bgCandidate = node;
      }
    }
    return bgCandidate;
  }

  function getElementClassText(el) {
    if (!el) return "";
    if (typeof el.className === "string") return el.className;
    if (el.className && typeof el.className.baseVal === "string") return el.className.baseVal;
    return "";
  }

  function hasQrHint(el) {
    if (!el) return false;
    const text = [
      el.getAttribute ? el.getAttribute("alt") : "",
      el.getAttribute ? el.getAttribute("title") : "",
      el.id || "",
      getElementClassText(el),
      el.currentSrc || el.src || ""
    ]
      .filter(Boolean)
      .join(" ");
    return /qr|qrcode|erweima|二维码|扫码/i.test(text);
  }

  function isCircularOrAvatar(el, rect) {
    if (hasQrHint(el)) return false;
    const hintText = [
      getElementClassText(el),
      el.id || "",
      el.getAttribute ? el.getAttribute("alt") : ""
    ]
      .filter(Boolean)
      .join(" ");
    if (/avatar|portrait|headimg|userpic|emoji|sticker/i.test(hintText)) {
      return true;
    }
    try {
      const br = (getComputedStyle(el).borderRadius || "").trim();
      if (br) {
        const pctMatch = br.match(/([\d.]+)%/);
        if (pctMatch && parseFloat(pctMatch[1]) >= 42) return true;
        const pxMatch = br.match(/^([\d.]+)px$/);
        if (pxMatch && rect && parseFloat(pxMatch[1]) >= Math.min(rect.width, rect.height) * 0.42) {
          return true;
        }
      }
    } catch (_) {}
    return false;
  }

  function isStandaloneImageDocument() {
    try {
      if (typeof document.contentType === "string" && /^image\//i.test(document.contentType)) {
        return true;
      }
      const body = document.body;
      if (
        body &&
        body.children &&
        body.children.length === 1 &&
        body.firstElementChild &&
        (body.firstElementChild.tagName || "").toUpperCase() === "IMG"
      ) {
        return true;
      }
    } catch (_) {}
    return false;
  }

  function isLikelyQrElement(el) {
    if (!el) return false;
    const tag = (el.tagName || "").toUpperCase();
    if (tag !== "IMG" && tag !== "CANVAS" && tag !== "SVG") return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;

    const ratio = r.width / r.height;

    // 浏览器直接打开的单图直链页面：放宽尺寸与比例限制，避免大图二维码被误杀
    if (isStandaloneImageDocument() && (tag === "IMG" || tag === "SVG")) {
      return r.width >= 60 && r.height >= 60 && r.width <= 2400 && r.height <= 2400 && ratio >= 0.45 && ratio <= 2.2;
    }

    if (hasQrHint(el)) {
      return r.width >= 56 && r.height >= 56 && r.width <= 800 && r.height <= 800 && ratio >= 0.65 && ratio <= 1.55;
    }

    // 无明确二维码语义提示时，保留正方形比例与头像排除，尺寸适度放宽避免漏检
    if (r.width < 80 || r.height < 80 || r.width > 680 || r.height > 680) return false;
    if (ratio < 0.85 || ratio > 1.18) return false;
    if (isCircularOrAvatar(el, r)) return false;
    return true;
  }

  // ============================================================
  // 4. 顶层 UI 工具与右键状态
  // ============================================================
  let lastContextTarget = null;
  let lastContextTime = 0;
  let lastIframeContext = null; // { source, frameId, time }
  let menuCommandIds = [];

  function removeHost(id) {
    const old = document.getElementById(id);
    if (old) old.remove();
  }

  let hoverTarget = null;
  let hoverShowTimer = null;
  let hoverHideTimer = null;
  let hoverThrottleTimer = null;

  function removeHoverUi() {
    clearTimeout(hoverShowTimer);
    clearTimeout(hoverHideTimer);
    clearTimeout(hoverThrottleTimer);
    hoverThrottleTimer = null;
    hoverTarget = null;
    removeHost(HOST_HOVER_ID);
  }

  function postToTop(payload) {
    try {
      window.top.postMessage(Object.assign({ [MSG_TAG]: true }, payload), "*");
    } catch (_) {}
  }

  function showResultToast({ ok, text, error, source, info }) {
    if (!IS_TOP_WINDOW) return;
    removeHost(HOST_TOAST_ID);

    const host = document.createElement("div");
    host.id = HOST_TOAST_ID;
    host.style.cssText = "position:fixed;top:18px;right:18px;z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "open" });

    const isUrl = ok && isHttpUrl(text);
    const borderColor = ok
      ? "rgba(56,189,248,.6)"
      : info
        ? "rgba(148,163,184,.5)"
        : "rgba(239,68,68,.55)";
    const titleColor = ok ? "#7dd3fc" : info ? "#e2e8f0" : "#fca5a5";
    const titleText = ok ? "✅ " + (source || "识别成功") : info ? "ℹ️ " + (source || "提示") : "⚠️ 识别提示";

    shadow.innerHTML = `
      <style>
        *{box-sizing:border-box;margin:0;padding:0}
        .card{
          width:348px;max-width:calc(100vw - 36px);background:#0f172a;color:#f1f5f9;
          border:1px solid ${borderColor};
          border-radius:14px;padding:14px 16px;box-shadow:0 18px 46px rgba(0,0,0,.55);
          font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
          animation:in .16s ease-out;
        }
        @keyframes in{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:none}}
        .hd{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}
        .title{font-size:14px;font-weight:700;color:${titleColor}}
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
      <div class="card" style="box-sizing:border-box;width:348px;max-width:calc(100vw - 36px);background:#0f172a;color:#f1f5f9;border:1px solid ${borderColor};border-radius:14px;padding:14px 16px;box-shadow:0 18px 46px rgba(0,0,0,.55);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;">
        <div class="hd" style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
          <div class="title" style="font-size:14px;font-weight:700;color:${titleColor};">${titleText}</div>
          <button class="close" id="btnClose" style="border:none;background:transparent;color:#94a3b8;font-size:16px;cursor:pointer;padding:2px 6px;border-radius:6px;">✕</button>
        </div>
        <div class="box" id="box" style="box-sizing:border-box;background:#1e293b;border:1px solid #334155;border-radius:9px;padding:10px 11px;font-size:13px;line-height:1.5;word-break:break-all;max-height:150px;overflow-y:auto;color:#e2e8f0;user-select:text;"></div>
        <div class="btns" id="btns" style="display:flex;gap:8px;margin-top:11px;flex-wrap:wrap;"></div>
      </div>
    `;

    shadow.getElementById("box").textContent = ok ? text : (error || "未识别到二维码");
    shadow.getElementById("btnClose").addEventListener("click", () => host.remove());

    const btns = shadow.getElementById("btns");
    const btnPrimaryStyle = "flex:1;padding:7px 10px;border-radius:8px;border:none;background:linear-gradient(135deg,#2563eb,#0ea5e9);color:#fff;font-size:12px;font-weight:600;cursor:pointer;text-align:center;";
    const btnSecondaryStyle = "flex:1;padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#f8fafc;font-size:12px;font-weight:600;cursor:pointer;text-align:center;";
    if (ok) {
      const btnCopy = document.createElement("button");
      btnCopy.className = "btn btn-p";
      btnCopy.style.cssText = btnPrimaryStyle;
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
        btnOpen.style.cssText = btnSecondaryStyle;
        btnOpen.textContent = "🔗 打开链接";
        btnOpen.addEventListener("click", () => GM_openInTab(text.trim(), { active: true }));
        btns.appendChild(btnOpen);
      }
    } else if (!info) {
      const btnPanel = document.createElement("button");
      btnPanel.className = "btn btn-p";
      btnPanel.style.cssText = btnPrimaryStyle;
      btnPanel.textContent = "🖼️ 改用粘贴 / 上传图片识别";
      btnPanel.addEventListener("click", () => {
        host.remove();
        openScannerPanel();
      });
      btns.appendChild(btnPanel);
    }

    document.documentElement.appendChild(host);
  }

  async function scanSingleElement(el, sourceLabel) {
    if (!IS_TOP_WINDOW) {
      postToTop({ type: "SCAN_START", frameId: FRAME_ID, source: sourceLabel });
      try {
        const text = await decodeElement(el);
        postToTop({
          type: "SCAN_RESULT",
          frameId: FRAME_ID,
          ok: !!text,
          text: text || "",
          error: text ? "" : "未在此图片中识别到二维码。",
          source: sourceLabel
        });
      } catch (err) {
        postToTop({
          type: "SCAN_RESULT",
          frameId: FRAME_ID,
          ok: false,
          text: "",
          error: err && err.message ? err.message : String(err),
          source: sourceLabel
        });
      }
      return;
    }

    showResultToast({ ok: false, info: true, source: sourceLabel, error: "⏳ 正在本地离线解码中…" });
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
  // 5. 点选网页图片 / Canvas / SVG 模式（Alt+Shift+Q）
  // ============================================================
  function startElementPicker(customTip) {
    if (!IS_TOP_WINDOW) return;
    removeHost(HOST_PICKER_ID);
    removeHost(HOST_PANEL_ID);
    removeHoverUi();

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
          box-shadow:0 10px 28px rgba(0,0,0,.45);max-width:calc(100vw - 32px);text-align:center;
          font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
        }
        .hl{
          position:fixed;display:none;border:2.5px solid #38bdf8;border-radius:6px;
          background:rgba(56,189,248,.16);box-shadow:0 0 0 2px rgba(15,23,42,.6);
          transition:all .06s ease-out;
        }
      </style>
      <div class="tip" id="tip" style="position:fixed;top:18px;left:50%;transform:translateX(-50%);background:rgba(15,23,42,.95);color:#f1f5f9;border:1px solid rgba(56,189,248,.6);padding:9px 18px;border-radius:999px;font-size:13px;font-weight:600;box-shadow:0 10px 28px rgba(0,0,0,.45);max-width:calc(100vw - 32px);text-align:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;"></div>
      <div class="hl" id="hl" style="position:fixed;display:none;border:2.5px solid #38bdf8;border-radius:6px;background:rgba(56,189,248,.16);box-shadow:0 0 0 2px rgba(15,23,42,.6);transition:all .06s ease-out;"></div>
    `;
    shadow.getElementById("tip").textContent =
      customTip || "🎯 移动鼠标点击要扫描的二维码图片 / Canvas / SVG · 按 ESC 或右键取消";
    document.documentElement.appendChild(host);
    const hl = shadow.getElementById("hl");

    let currentTarget = null;

    function cleanup() {
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("contextmenu", onCancel, true);
      document.removeEventListener("keydown", onKey, true);
      host.remove();
    }

    function onMove(e) {
      const target = findScannableAtPoint(e.clientX, e.clientY);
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
      const target = findScannableAtPoint(e.clientX, e.clientY) || currentTarget;
      cleanup();
      if (!target) {
        showResultToast({ ok: false, error: "你点击的位置不是图片、画布或 SVG，请重试。" });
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

  // ============================================================
  // 6. 自动扫描当前页面可视区域内的所有图片、Canvas 与 SVG
  // ============================================================
  async function scanVisiblePageElements() {
    if (!IS_TOP_WINDOW) return;
    showResultToast({ ok: false, info: true, source: "扫描全页", error: "⏳ 正在扫描当前页面中的图片、画布与 SVG…" });
    const candidates = Array.from(document.querySelectorAll("img, canvas, svg")).filter((el) => {
      if (isOwnUiNode(el)) return false;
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
      error: `已扫描页面可视区域 ${Math.min(candidates.length, 25)} 个元素，未检测到二维码。可尝试「点选图片」或截图后按 Alt+Shift+E 打开面板粘贴识别。`
    });
  }

  // ============================================================
  // 7. 扫描控制面板（Ctrl+V 粘贴 / 拖拽 / 悬停模式 / 网站禁用规则 / 历史记录）
  // ============================================================
  function openScannerPanel() {
    if (!IS_TOP_WINDOW) return;
    removeHost(HOST_PANEL_ID);
    removeHoverUi();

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
          width:440px;max-width:100%;max-height:88vh;display:flex;flex-direction:column;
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
          padding:8px 10px;border-radius:9px;border:1px solid #334155;background:#1e293b;
          color:#f8fafc;font-size:12px;font-weight:600;cursor:pointer;
        }
        .btn:hover{border-color:#38bdf8}
        .btn-sm{padding:5px 9px;font-size:11.5px;border-radius:7px}
        .btn-p{background:linear-gradient(135deg,#2563eb,#0ea5e9);border-color:transparent;color:#fff}
        .btn-d{border-color:rgba(239,68,68,.55);color:#fecaca;background:rgba(127,29,29,.28)}
        .btn-d:hover{border-color:#f87171}
        .btn-ok{border-color:rgba(34,197,94,.55);color:#bbf7d0;background:rgba(20,83,45,.32)}
        .drop{
          border:1.5px dashed #3b527a;border-radius:11px;background:#131c31;padding:14px 12px;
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
        .sec{
          background:#131c31;border:1px solid #263450;border-radius:11px;
          padding:10px 12px;margin-bottom:12px;
        }
        .sec-title{font-size:12px;font-weight:700;color:#cbd5e1;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center}
        .status-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:9px;font-size:12px}
        .host-badge{
          color:#e2e8f0;background:#0b1120;border:1px solid #263450;border-radius:6px;
          padding:3px 7px;font-size:11.5px;max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
        }
        .sel-label{display:block;font-size:11.5px;color:#94a3b8;margin-bottom:5px}
        .sel{
          width:100%;background:#0b1120;color:#f1f5f9;border:1px solid #334155;border-radius:8px;
          padding:6px 8px;font-size:12px;outline:none;margin-bottom:10px;
        }
        .sel:focus,.ta:focus{border-color:#38bdf8}
        .chips{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}
        .chip{
          display:inline-flex;align-items:center;gap:4px;background:#1e293b;border:1px solid #334155;
          color:#e2e8f0;border-radius:999px;padding:2px 8px;font-size:11px;
        }
        .chip-x{border:none;background:transparent;color:#94a3b8;cursor:pointer;font-size:12px;line-height:1}
        .chip-x:hover{color:#fca5a5}
        .ta{
          width:100%;min-height:66px;resize:vertical;background:#0b1120;color:#e2e8f0;
          border:1px solid #334155;border-radius:8px;padding:7px 9px;font-size:11.5px;line-height:1.45;
          font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;outline:none;
        }
        .rule-ops{display:flex;gap:7px;margin-top:7px;align-items:center}
        .save-tip{font-size:11px;color:#4ade80;margin-left:auto}
        .wl-box{margin-top:10px;padding-top:10px;border-top:1px dashed #263450;display:none}
        .sec-hd{display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#94a3b8;margin-bottom:6px}
        .link{border:none;background:transparent;color:#94a3b8;font-size:11.5px;cursor:pointer}
        .link:hover{color:#fca5a5}
        .hlist{display:flex;flex-direction:column;gap:6px;max-height:160px;overflow-y:auto}
        .hitem{background:#131c31;border:1px solid #263450;border-radius:9px;padding:8px 10px}
        .htext{font-size:12px;word-break:break-all;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
        .hfoot{display:flex;justify-content:space-between;margin-top:5px;font-size:11px;color:#94a3b8}
        .hops{display:flex;gap:8px}
        .hop{border:none;background:transparent;color:#7dd3fc;font-size:11px;cursor:pointer}
        .hop:hover{text-decoration:underline}
        .empty{text-align:center;padding:14px;color:#64748b;font-size:12px;background:#131c31;border-radius:9px}
        .tip-foot{margin-top:10px;font-size:11px;color:#64748b;text-align:center;line-height:1.5}
      </style>
      <div class="mask" id="mask" style="position:fixed;inset:0;background:rgba(6,10,20,.62);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;">
        <div class="card" style="box-sizing:border-box;width:440px;max-width:100%;max-height:88vh;display:flex;flex-direction:column;background:#0f172a;color:#f1f5f9;border:1px solid #334155;border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,.6);overflow:hidden;">
          <div class="hd" style="display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid #1e293b;background:#131d33;">
            <div>
              <div class="title">⚡ QRScanner 油猴离线二维码扫描 v1.2.1</div>
              <div class="sub">ZXing-WASM + 增强版 jsQR · 支持彩色圆点艺术码与右键菜单</div>
            </div>
            <button class="close" id="btnClose">✕</button>
          </div>
          <div class="bd" style="padding:14px 16px;overflow-y:auto;">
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

            <div class="sec">
              <div class="sec-title"><span>⚙️ 悬停按钮与网站规则</span></div>
              <div class="status-row">
                <span class="host-badge" id="curHostBadge">当前站：未知</span>
                <button class="btn btn-sm" id="btnToggleSite">🚫 禁用当前站</button>
              </div>
              <label class="sel-label" for="selHoverMode">悬停扫码按钮显示策略</label>
              <select class="sel" id="selHoverMode">
                <option value="smart">智能显示（仅接近正方形且排除头像与禁用站）</option>
                <option value="whitelist">仅在白名单网站显示</option>
                <option value="off">关闭悬停按钮（仅用右键菜单 / Alt+右键）</option>
              </select>

              <div class="sel-label">指定不用二维码扫描器的网站（黑名单）</div>
              <div class="chips" id="disabledChips"></div>
              <textarea class="ta" id="taDisabled" placeholder="每行一个域名或通配符，例如：&#10;bilibili.com&#10;*.taobao.com&#10;pixiv.net"></textarea>
              <div class="rule-ops">
                <button class="btn btn-sm btn-p" id="btnSaveDisabled">保存规则</button>
                <button class="btn btn-sm" id="btnAddCurDisabled">＋ 禁用当前站</button>
                <span class="save-tip" id="disabledTip"></span>
              </div>

              <div class="wl-box" id="wlBox">
                <div class="sel-label">悬停按钮白名单网站（仅这些网站自动浮现「扫码」按钮）</div>
                <textarea class="ta" id="taWhitelist" placeholder="每行一个域名或通配符，例如：&#10;github.com&#10;*.example.com"></textarea>
                <div class="rule-ops">
                  <button class="btn btn-sm btn-p" id="btnSaveWl">保存白名单</button>
                  <button class="btn btn-sm" id="btnAddCurWl">＋ 加入当前站</button>
                  <span class="save-tip" id="wlTip"></span>
                </div>
              </div>
            </div>

            <div class="sec-hd">
              <span>🕒 跨站扫描历史</span>
              <button class="link" id="btnClear">清空</button>
            </div>
            <div class="hlist" id="hlist"></div>
            <div class="tip-foot">右键图片→Tampermonkey→扫描 · Alt+右键秒扫 · Alt+Shift+Q 点选 · Alt+Shift+E 面板</div>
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

    const curHostBadge = shadow.getElementById("curHostBadge");
    const btnToggleSite = shadow.getElementById("btnToggleSite");
    const selHoverMode = shadow.getElementById("selHoverMode");
    const disabledChips = shadow.getElementById("disabledChips");
    const taDisabled = shadow.getElementById("taDisabled");
    const btnSaveDisabled = shadow.getElementById("btnSaveDisabled");
    const btnAddCurDisabled = shadow.getElementById("btnAddCurDisabled");
    const disabledTip = shadow.getElementById("disabledTip");

    const wlBox = shadow.getElementById("wlBox");
    const taWhitelist = shadow.getElementById("taWhitelist");
    const btnSaveWl = shadow.getElementById("btnSaveWl");
    const btnAddCurWl = shadow.getElementById("btnAddCurWl");
    const wlTip = shadow.getElementById("wlTip");

    function flashTip(el, msg) {
      el.textContent = msg;
      setTimeout(() => { el.textContent = ""; }, 1800);
    }

    function renderRulesUi() {
      const hostName = getCurrentHost();
      const disabled = isCurrentSiteDisabled();
      if (hostName) {
        curHostBadge.textContent = (disabled ? "已禁用：" : "当前站：") + hostName;
        curHostBadge.title = hostName;
        btnToggleSite.disabled = false;
        btnAddCurDisabled.disabled = false;
        btnAddCurWl.disabled = false;
        btnToggleSite.className = "btn btn-sm " + (disabled ? "btn-ok" : "btn-d");
        btnToggleSite.textContent = disabled ? "✅ 恢复当前站" : "🚫 禁用当前站";
      } else {
        curHostBadge.textContent = "当前页面无域名";
        btnToggleSite.disabled = true;
        btnAddCurDisabled.disabled = true;
        btnAddCurWl.disabled = true;
        btnToggleSite.className = "btn btn-sm";
        btnToggleSite.textContent = "不可用";
      }

      const mode = getHoverMode();
      selHoverMode.value = mode;
      wlBox.style.display = mode === "whitelist" ? "block" : "none";

      const rules = getDisabledSites();
      taDisabled.value = rules.join("\n");
      disabledChips.innerHTML = "";
      if (rules.length === 0) {
        const em = document.createElement("span");
        em.style.cssText = "font-size:11px;color:#64748b;";
        em.textContent = "暂未禁用任何网站";
        disabledChips.appendChild(em);
      } else {
        for (const r of rules) {
          const chip = document.createElement("span");
          chip.className = "chip";
          const label = document.createElement("span");
          label.textContent = r;
          const del = document.createElement("button");
          del.className = "chip-x";
          del.type = "button";
          del.title = "移除规则 " + r;
          del.textContent = "×";
          del.addEventListener("click", () => {
            removeDisabledSite(r);
            renderRulesUi();
            flashTip(disabledTip, "已移除");
          });
          chip.appendChild(label);
          chip.appendChild(del);
          disabledChips.appendChild(chip);
        }
      }

      taWhitelist.value = getHoverWhitelist().join("\n");
    }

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

    btnToggleSite.addEventListener("click", () => {
      const res = toggleCurrentSiteDisabled();
      renderRulesUi();
      flashTip(disabledTip, res.disabled ? "已禁用当前站" : "已恢复当前站");
    });

    selHoverMode.addEventListener("change", () => {
      setHoverMode(selHoverMode.value);
      wlBox.style.display = selHoverMode.value === "whitelist" ? "block" : "none";
    });

    btnSaveDisabled.addEventListener("click", () => {
      setDisabledSites(parseRulesText(taDisabled.value));
      renderRulesUi();
      flashTip(disabledTip, "已保存");
    });

    btnAddCurDisabled.addEventListener("click", () => {
      const h = getCurrentHost();
      if (!h) return;
      addDisabledSite(h);
      renderRulesUi();
      flashTip(disabledTip, "已禁用当前站");
    });

    btnSaveWl.addEventListener("click", () => {
      setHoverWhitelist(parseRulesText(taWhitelist.value));
      renderRulesUi();
      flashTip(wlTip, "已保存");
    });

    btnAddCurWl.addEventListener("click", () => {
      const h = getCurrentHost();
      if (!h) return;
      const list = getHoverWhitelist();
      if (!list.includes(h)) list.push(h);
      setHoverWhitelist(list);
      renderRulesUi();
      flashTip(wlTip, "已加入白名单");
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
    renderRulesUi();
    renderHistory();
  }

  // ============================================================
  // 8. 悬停扫码胶囊（仅顶层、延迟弹出、穿透遮罩、带一键停用当前站按钮）
  // ============================================================
  function positionHoverHost(host, el) {
    const r = el.getBoundingClientRect();
    const top = Math.max(6, Math.min(window.innerHeight - 36, r.top + 8));
    const left = Math.max(6, Math.min(window.innerWidth - 108, r.right - 100));
    host.style.top = top + "px";
    host.style.left = left + "px";
  }

  function showHoverScanButton(el) {
    if (!shouldShowHoverOnCurrentSite()) return;
    if (document.getElementById(HOST_PICKER_ID) || document.getElementById(HOST_PANEL_ID)) return;

    clearTimeout(hoverHideTimer);
    hoverTarget = el;

    let host = document.getElementById(HOST_HOVER_ID);
    if (!host) {
      host = document.createElement("div");
      host.id = HOST_HOVER_ID;
      host.style.cssText = "position:fixed;z-index:2147483645;";
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = `
        <style>
          .fab-wrap{
            display:inline-flex;align-items:center;border-radius:999px;overflow:hidden;
            border:1px solid rgba(56,189,248,.75);background:rgba(15,23,42,.9);
            box-shadow:0 4px 14px rgba(0,0,0,.42);backdrop-filter:blur(6px);
            font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
          }
          .fab{
            display:inline-flex;align-items:center;gap:4px;padding:4px 8px 4px 9px;
            border:none;background:transparent;color:#e0f2fe;font-size:12px;font-weight:600;
            cursor:pointer;transition:background .12s;
          }
          .fab:hover{background:#0284c7;color:#fff}
          .fab-dis{
            border:none;border-left:1px solid rgba(56,189,248,.35);background:transparent;
            color:#94a3b8;font-size:12px;padding:4px 7px;cursor:pointer;transition:background .12s,color .12s;
          }
          .fab-dis:hover{background:rgba(239,68,68,.85);color:#fff}
        </style>
        <div class="fab-wrap" style="display:inline-flex;align-items:center;border-radius:999px;overflow:hidden;border:1px solid rgba(56,189,248,.75);background:rgba(15,23,42,.92);box-shadow:0 4px 14px rgba(0,0,0,.42);backdrop-filter:blur(6px);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;">
          <button class="fab" id="fab" type="button" style="display:inline-flex;align-items:center;gap:4px;padding:4px 8px 4px 9px;border:none;background:transparent;color:#e0f2fe;font-size:12px;font-weight:600;line-height:1.2;cursor:pointer;">🔍 扫码</button>
          <button class="fab-dis" id="fabDis" type="button" title="在当前网站停用 QRScanner" style="border:none;border-left:1px solid rgba(56,189,248,.35);background:transparent;color:#94a3b8;font-size:12px;line-height:1.2;padding:4px 7px;cursor:pointer;">✕</button>
        </div>
      `;
      const btn = shadow.getElementById("fab");
      const btnDis = shadow.getElementById("fabDis");
      btn.addEventListener("mouseenter", () => {
        btn.style.background = "#0284c7";
        btn.style.color = "#fff";
      });
      btn.addEventListener("mouseleave", () => {
        btn.style.background = "transparent";
        btn.style.color = "#e0f2fe";
      });
      btnDis.addEventListener("mouseenter", () => {
        btnDis.style.background = "rgba(239,68,68,.85)";
        btnDis.style.color = "#fff";
      });
      btnDis.addEventListener("mouseleave", () => {
        btnDis.style.background = "transparent";
        btnDis.style.color = "#94a3b8";
      });
      host.addEventListener("mouseenter", () => {
        clearTimeout(hoverHideTimer);
        clearTimeout(hoverShowTimer);
      });
      host.addEventListener("mouseleave", scheduleHideHover);
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const target = hoverTarget;
        removeHoverUi();
        if (target) scanSingleElement(target, "悬停一键识别");
      });
      btnDis.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const h = getCurrentHost();
        if (h) {
          addDisabledSite(h);
          removeHoverUi();
          showResultToast({
            ok: false,
            info: true,
            source: "已停用",
            error: `已在本站（${h}）停用 QRScanner，可从油猴菜单或 Alt+Shift+E 面板随时恢复。`
          });
        }
      });
      document.documentElement.appendChild(host);
    }

    positionHoverHost(host, el);
  }

  function scheduleHideHover() {
    clearTimeout(hoverShowTimer);
    clearTimeout(hoverHideTimer);
    hoverHideTimer = setTimeout(() => {
      removeHost(HOST_HOVER_ID);
      hoverTarget = null;
    }, 320);
  }

  // ============================================================
  // 9. 右键菜单集成、跨 iframe 通信与事件绑定
  // ============================================================
  function triggerContextMenuScan() {
    const now = Date.now();
    const topValid =
      lastContextTarget && now - lastContextTime <= CONTEXT_TARGET_TTL_MS ? lastContextTime : 0;
    const iframeValid =
      lastIframeContext && lastIframeContext.source && now - lastIframeContext.time <= CONTEXT_TARGET_TTL_MS
        ? lastIframeContext.time
        : 0;

    if (iframeValid > topValid && lastIframeContext && lastIframeContext.source) {
      try {
        lastIframeContext.source.postMessage(
          {
            [MSG_TAG]: true,
            type: "SCAN_LAST_CONTEXT",
            frameId: lastIframeContext.frameId
          },
          "*"
        );
        return;
      } catch (_) {}
    }

    if (topValid > 0 && lastContextTarget) {
      scanSingleElement(lastContextTarget, "右键菜单识别");
      return;
    }

    startElementPicker("未检测到刚右键的图片，请直接点击要扫描的二维码 · ESC 或右键取消");
  }

  function refreshMenuCommands() {
    if (!IS_TOP_WINDOW || typeof GM_registerMenuCommand !== "function") return;
    if (typeof GM_unregisterMenuCommand === "function") {
      for (const id of menuCommandIds) {
        try {
          GM_unregisterMenuCommand(id);
        } catch (_) {}
      }
    }
    menuCommandIds = [];

    const register = (label, fn) => {
      const id = GM_registerMenuCommand(label, fn);
      if (id !== undefined && id !== null) {
        menuCommandIds.push(id);
      }
    };

    register("🔍 扫描右键选中的图片", triggerContextMenuScan);
    register("⚡ 打开 QRScanner 面板 (Alt+Shift+E)", openScannerPanel);

    const hostName = getCurrentHost();
    if (hostName) {
      const disabled = isCurrentSiteDisabled();
      register(
        disabled ? `✅ 在当前网站恢复启用 (${hostName})` : `🚫 在当前网站禁用 (${hostName})`,
        () => {
          const res = toggleCurrentSiteDisabled();
          showResultToast({
            ok: false,
            info: true,
            source: res.disabled ? "已禁用当前站" : "已恢复当前站",
            error: res.disabled
              ? `已在 ${res.host} 停用 QRScanner（Alt+右键与悬停按钮已停止触发，可随时从此菜单恢复）。`
              : `已在 ${res.host} 恢复启用 QRScanner。`
          });
        }
      );
    }
  }

  // 跨 iframe 消息协作
  window.addEventListener("message", (e) => {
    const data = e && e.data;
    if (!data || data[MSG_TAG] !== true) return;

    if (IS_TOP_WINDOW) {
      if (data.type === "CONTEXT_TARGET") {
        lastIframeContext = {
          source: e.source,
          frameId: data.frameId,
          time: data.time || Date.now()
        };
      } else if (data.type === "SCAN_START") {
        showResultToast({
          ok: false,
          info: true,
          source: data.source || "iframe 识别",
          error: "⏳ 正在本地离线解码中…"
        });
      } else if (data.type === "SCAN_RESULT") {
        if (data.ok && data.text) {
          saveHistory(data.text, data.source || "iframe 识别");
          showResultToast({ ok: true, text: data.text, source: data.source || "iframe 识别" });
        } else {
          showResultToast({ ok: false, error: data.error || "未在此图片中识别到二维码。" });
        }
      } else if (data.type === "DISABLE_SITE") {
        const h = getCurrentHost();
        if (h) {
          addDisabledSite(h);
          showResultToast({
            ok: false,
            info: true,
            source: "已禁用当前站",
            error: `已在本站（${h}）停用 QRScanner。`
          });
        }
      }
      return;
    }

    // iframe 收到顶层转发的右键菜单扫码请求
    if (data.type === "SCAN_LAST_CONTEXT" && data.frameId === FRAME_ID && lastContextTarget) {
      scanSingleElement(lastContextTarget, "右键菜单识别");
    }
  });

  // 右键捕获：普通右键不拦截（保留原生菜单并记录目标），Alt+右键直接秒扫
  window.addEventListener(
    "contextmenu",
    (e) => {
      const hit = findScannableAtPoint(e.clientX, e.clientY);

      if (!e.altKey) {
        if (hit) {
          lastContextTarget = hit;
          lastContextTime = Date.now();
          if (!IS_TOP_WINDOW) {
            postToTop({ type: "CONTEXT_TARGET", frameId: FRAME_ID, time: lastContextTime });
          }
        }
        return;
      }

      if (isCurrentSiteDisabled()) return;
      if (hit) {
        e.preventDefault();
        e.stopPropagation();
        scanSingleElement(hit, "Alt+右键秒扫");
      }
    },
    true
  );

  // 顶层独有：悬停检测（前缘+尾触发节流 + mouseover 双保险 + 延迟 + 穿透遮罩）、快捷键与油猴菜单
  if (IS_TOP_WINDOW) {
    let lastMoveCheck = 0;
    let lastMoveEvent = null;
    let pendingHoverCandidate = null;

    function handleHoverPoint(clientX, clientY, rawTarget) {
      if (!shouldShowHoverOnCurrentSite()) return;

      const hoverHost = document.getElementById(HOST_HOVER_ID);
      if (hoverHost && rawTarget && isOwnUiNode(rawTarget)) {
        clearTimeout(hoverHideTimer);
        return;
      }

      const target = findScannableAtPoint(clientX, clientY);
      if (target && isOwnUiNode(target)) return;

      if (target && isLikelyQrElement(target)) {
        if (target === hoverTarget && hoverHost) {
          clearTimeout(hoverHideTimer);
          positionHoverHost(hoverHost, target);
          return;
        }
        if (pendingHoverCandidate === target) return;
        pendingHoverCandidate = target;
        clearTimeout(hoverShowTimer);
        clearTimeout(hoverHideTimer);
        hoverShowTimer = setTimeout(() => {
          pendingHoverCandidate = null;
          if (shouldShowHoverOnCurrentSite() && document.contains(target) && isLikelyQrElement(target)) {
            showHoverScanButton(target);
          }
        }, HOVER_DELAY_MS);
      } else {
        pendingHoverCandidate = null;
        if (hoverTarget) {
          scheduleHideHover();
        } else {
          clearTimeout(hoverShowTimer);
        }
      }
    }

    document.addEventListener(
      "mousemove",
      (e) => {
        if (!shouldShowHoverOnCurrentSite()) return;
        const now = Date.now();
        const elapsed = now - lastMoveCheck;
        lastMoveEvent = { clientX: e.clientX, clientY: e.clientY, target: e.target };

        if (elapsed >= 80) {
          lastMoveCheck = now;
          clearTimeout(hoverThrottleTimer);
          hoverThrottleTimer = null;
          handleHoverPoint(e.clientX, e.clientY, e.target);
        } else if (!hoverThrottleTimer) {
          // 尾触发：鼠标快速移入图片后立刻停住时，补跑最后一次坐标检测
          hoverThrottleTimer = setTimeout(() => {
            hoverThrottleTimer = null;
            lastMoveCheck = Date.now();
            if (lastMoveEvent) {
              handleHoverPoint(lastMoveEvent.clientX, lastMoveEvent.clientY, lastMoveEvent.target);
            }
          }, Math.max(0, 80 - elapsed));
        }
      },
      true
    );

    document.addEventListener(
      "mouseover",
      (e) => {
        if (!shouldShowHoverOnCurrentSite()) return;
        const t = e.target;
        if (!t) return;
        const tag = (t.tagName || "").toUpperCase();
        if (tag === "IMG" || tag === "CANVAS" || tag === "SVG" || isOwnUiNode(t)) {
          handleHoverPoint(e.clientX, e.clientY, t);
        }
      },
      true
    );

    window.addEventListener("scroll", () => {
      pendingHoverCandidate = null;
      lastMoveEvent = null;
      removeHoverUi();
    }, { passive: true });

    // 全局快捷键：Alt+Shift+Q 点选图片（禁用站不响应）；Alt+Shift+E 打开面板（随时可用以便恢复）
    window.addEventListener("keydown", (e) => {
      if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
      const key = (e.key || "").toUpperCase();
      if (key === "Q") {
        if (isCurrentSiteDisabled()) return;
        e.preventDefault();
        startElementPicker();
      } else if (key === "E") {
        e.preventDefault();
        openScannerPanel();
      }
    });

    refreshMenuCommands();
  }
})();
