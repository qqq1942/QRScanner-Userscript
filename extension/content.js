/* global chrome, QRRules */
(function () {
  "use strict";

  if (window.__qrScannerExtLoaded) return;
  window.__qrScannerExtLoaded = true;

  const IS_TOP_WINDOW = window.top === window.self;
  const MSG_TAG = "__qrscanner_ext_v1__";
  const HOVER_DELAY_MS = 200;

  const HOST_TOAST_ID = "__qr_ext_toast_host";
  const HOST_PICKER_ID = "__qr_ext_picker_host";
  const HOST_HOVER_ID = "__qr_ext_hover_host";
  const OWN_HOST_IDS = new Set([HOST_TOAST_ID, HOST_PICKER_ID, HOST_HOVER_ID]);

  let currentSettings = {
    hoverMode: "smart",
    disabledSites: [],
    hoverWhitelist: []
  };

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
    return location && location.pathname ? location.pathname.toLowerCase() : "/";
  }

  function isCurrentSiteDisabled() {
    return QRRules.isSiteDisabledWithRules(
      currentSettings.disabledSites,
      getCurrentHost(),
      getCurrentPathname()
    );
  }

  function shouldShowHoverOnCurrentSite() {
    if (!IS_TOP_WINDOW) return false;
    return QRRules.shouldShowHover(currentSettings, getCurrentHost(), getCurrentPathname());
  }

  QRRules.loadSettings().then((s) => {
    currentSettings = s;
    if (!shouldShowHoverOnCurrentSite()) removeHoverUi();
  });

  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (
        changes[QRRules.HOVER_MODE_KEY] ||
        changes[QRRules.DISABLED_SITES_KEY] ||
        changes[QRRules.HOVER_WHITELIST_KEY]
      ) {
        QRRules.loadSettings().then((s) => {
          currentSettings = s;
          if (!shouldShowHoverOnCurrentSite()) removeHoverUi();
        });
      }
    });
  }

  // ============================================================
  // 1. 工具函数与元素载荷提取（优先本地零网络读取）
  // ============================================================
  function removeHost(id) {
    const old = document.getElementById(id);
    if (old) old.remove();
  }

  function isOwnUiNode(node) {
    let cur = node;
    while (cur) {
      if (cur.id && OWN_HOST_IDS.has(cur.id)) return true;
      cur = cur.parentNode || cur.host || null;
    }
    return false;
  }

  function copyText(text) {
    // CSP: sandbox 页面（origin === "null"）异步 clipboard.writeText 会被拦截且丢失手势，直接同步 fallbackCopy
    if (window.origin === "null" || !navigator.clipboard || !navigator.clipboard.writeText) {
      fallbackCopy(text);
      return;
    }
    navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  }

  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0;";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); } catch (_) {}
    ta.remove();
  }

  function postToTop(payload) {
    try {
      window.top.postMessage(Object.assign({ [MSG_TAG]: true }, payload), "*");
    } catch (_) {}
  }

  function loadImageFromUrl(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("SVG 渲染失败"));
      img.src = url;
    });
  }

  async function svgToDataUrl(svgEl) {
    const clone = svgEl.cloneNode(true);
    if (!clone.getAttribute("xmlns")) {
      clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    }
    let w = 0;
    let h = 0;
    const rect = svgEl.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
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

    const svgText = new XMLSerializer().serializeToString(clone);
    const svgDataUrl = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgText);
    const img = await loadImageFromUrl(svgDataUrl);

    const pad = 24;
    const c = document.createElement("canvas");
    c.width = w + pad * 2;
    c.height = h + pad * 2;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, pad, pad, w, h);
    return c.toDataURL("image/png");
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

  async function extractElementPayload(el) {
    if (!el) throw new Error("未选中有效元素");
    const tag = (el.tagName || "").toUpperCase();

    if (tag === "SVG" || (typeof SVGElement !== "undefined" && el instanceof SVGElement)) {
      const svg = tag === "SVG" ? el : (el.closest ? el.closest("svg") : el);
      return { dataUrl: await svgToDataUrl(svg || el) };
    }

    if (tag === "CANVAS") {
      try {
        return { dataUrl: el.toDataURL("image/png") };
      } catch (_) {
        throw new Error("画布已受跨域保护，无法直接读取像素");
      }
    }

    if (tag === "IMG") {
      if (el.complete && el.naturalWidth > 0 && el.naturalHeight > 0) {
        try {
          const probe = document.createElement("canvas");
          probe.width = 1;
          probe.height = 1;
          const pctx = probe.getContext("2d", { willReadFrequently: true });
          pctx.drawImage(el, 0, 0, 1, 1);
          pctx.getImageData(0, 0, 1, 1);

          const c = document.createElement("canvas");
          c.width = el.naturalWidth;
          c.height = el.naturalHeight;
          const ctx = c.getContext("2d");
          ctx.drawImage(el, 0, 0, el.naturalWidth, el.naturalHeight);
          return { dataUrl: c.toDataURL("image/png") };
        } catch (_) {
          // 跨域图片画布被污染时，交给后台 offscreen 拉取原图解码
        }
      }
      const src = el.currentSrc || el.src;
      if (!src) throw new Error("图片没有有效地址");
      return { imageUrl: src };
    }

    const bgUrl = extractBgUrl(el);
    if (bgUrl) {
      return { imageUrl: bgUrl };
    }

    throw new Error("当前元素不是图片、画布或 SVG");
  }

  function requestDecode(payload, sourceLabel, saveHistory = true) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        {
          type: "DECODE_REQUEST",
          imageUrl: payload.imageUrl || "",
          dataUrl: payload.dataUrl || "",
          source: sourceLabel,
          saveHistory
        },
        (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message || "后台解码通信失败" });
          } else {
            resolve(res || { ok: false, error: "未返回解码结果" });
          }
        }
      );
    });
  }

  // ============================================================
  // 2. 遮罩层穿透与疑似二维码判定
  // ============================================================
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
    if (isStandaloneImageDocument() && (tag === "IMG" || tag === "SVG")) {
      return r.width >= 60 && r.height >= 60 && r.width <= 2400 && r.height <= 2400 && ratio >= 0.45 && ratio <= 2.2;
    }
    if (hasQrHint(el)) {
      return r.width >= 56 && r.height >= 56 && r.width <= 800 && r.height <= 800 && ratio >= 0.65 && ratio <= 1.55;
    }
    if (r.width < 80 || r.height < 80 || r.width > 680 || r.height > 680) return false;
    if (ratio < 0.85 || ratio > 1.18) return false;
    if (isCircularOrAvatar(el, r)) return false;
    return true;
  }

  // ============================================================
  // 3. 结果提示卡片（Shadow DOM + 行内样式兜底）
  // ============================================================
  function showResultToast({ ok, text, error, source, info }) {
    if (!IS_TOP_WINDOW) return;
    removeHost(HOST_TOAST_ID);

    const host = document.createElement("div");
    host.id = HOST_TOAST_ID;
    host.style.cssText = "position:fixed;top:18px;right:18px;z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "open" });

    const isUrl = ok && QRRules.isHttpUrl(text);
    const borderColor = ok
      ? "rgba(56,189,248,.6)"
      : info
        ? "rgba(148,163,184,.5)"
        : "rgba(239,68,68,.55)";
    const titleColor = ok ? "#7dd3fc" : info ? "#e2e8f0" : "#fca5a5";
    const titleText = ok ? "✅ " + (source || "识别成功") : info ? "ℹ️ " + (source || "提示") : "⚠️ 识别提示";

    shadow.innerHTML = `
      <div style="box-sizing:border-box;width:348px;max-width:calc(100vw - 36px);background:#0f172a;color:#f1f5f9;border:1px solid ${borderColor};border-radius:14px;padding:14px 16px;box-shadow:0 18px 46px rgba(0,0,0,.55);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
          <div style="font-size:14px;font-weight:700;color:${titleColor};">${titleText}</div>
          <button id="btnClose" type="button" style="border:none;background:transparent;color:#94a3b8;font-size:16px;cursor:pointer;padding:2px 6px;border-radius:6px;">✕</button>
        </div>
        <div id="box" style="box-sizing:border-box;background:#1e293b;border:1px solid #334155;border-radius:9px;padding:10px 11px;font-size:13px;line-height:1.5;word-break:break-all;max-height:150px;overflow-y:auto;color:#e2e8f0;user-select:text;"></div>
        <div id="btns" style="display:flex;gap:8px;margin-top:11px;flex-wrap:wrap;"></div>
      </div>
    `;

    shadow.getElementById("box").textContent = ok ? text : (error || "未识别到二维码");
    shadow.getElementById("btnClose").addEventListener("click", () => host.remove());

    const btns = shadow.getElementById("btns");
    if (ok) {
      const btnCopy = document.createElement("button");
      btnCopy.type = "button";
      btnCopy.style.cssText = "flex:1;padding:7px 10px;border-radius:8px;border:none;background:linear-gradient(135deg,#2563eb,#0ea5e9);color:#fff;font-size:12px;font-weight:600;cursor:pointer;text-align:center;";
      btnCopy.textContent = "📋 复制内容";
      btnCopy.addEventListener("click", () => {
        copyText(text);
        btnCopy.textContent = "✅ 已复制";
        setTimeout(() => { btnCopy.textContent = "📋 复制内容"; }, 1600);
      });
      btns.appendChild(btnCopy);

      if (isUrl) {
        const btnOpen = document.createElement("button");
        btnOpen.type = "button";
        btnOpen.style.cssText = "flex:1;padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#f8fafc;font-size:12px;font-weight:600;cursor:pointer;text-align:center;";
        btnOpen.textContent = "🔗 打开链接";
        btnOpen.addEventListener("click", () => {
          const targetUrl = text.trim();
          chrome.runtime.sendMessage({ type: "OPEN_TAB", url: targetUrl }, (res) => {
            if (chrome.runtime.lastError || !res || !res.ok) {
              window.open(targetUrl, "_blank", "noopener");
            }
          });
        });
        btns.appendChild(btnOpen);
      }
    }

    document.documentElement.appendChild(host);
  }

  async function scanSingleElement(el, sourceLabel) {
    if (!IS_TOP_WINDOW) {
      postToTop({ type: "SCAN_START", source: sourceLabel });
      try {
        const payload = await extractElementPayload(el);
        const res = await requestDecode(payload, sourceLabel, true);
        postToTop({
          type: "SCAN_RESULT",
          ok: !!(res && res.ok),
          text: res && res.text ? res.text : "",
          error: res && res.error ? res.error : "未在此图片中识别到二维码。",
          source: sourceLabel
        });
      } catch (err) {
        postToTop({
          type: "SCAN_RESULT",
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
      const payload = await extractElementPayload(el);
      const res = await requestDecode(payload, sourceLabel, true);
      if (res && res.ok && res.text) {
        showResultToast({ ok: true, text: res.text, source: sourceLabel });
      } else {
        showResultToast({ ok: false, error: (res && res.error) || "未在此图片中识别到二维码。" });
      }
    } catch (err) {
      showResultToast({ ok: false, error: err && err.message ? err.message : String(err) });
    }
  }

  // ============================================================
  // 4. 点选模式与全页扫描
  // ============================================================
  function startElementPicker(customTip) {
    if (!IS_TOP_WINDOW) return;
    removeHost(HOST_PICKER_ID);
    removeHoverUi();

    const host = document.createElement("div");
    host.id = HOST_PICKER_ID;
    host.style.cssText = "position:fixed;inset:0;z-index:2147483646;pointer-events:none;";
    const shadow = host.attachShadow({ mode: "open" });

    shadow.innerHTML = `
      <div id="tip" style="position:fixed;top:18px;left:50%;transform:translateX(-50%);background:rgba(15,23,42,.95);color:#f1f5f9;border:1px solid rgba(56,189,248,.6);padding:9px 18px;border-radius:999px;font-size:13px;font-weight:600;box-shadow:0 10px 28px rgba(0,0,0,.45);max-width:calc(100vw - 32px);text-align:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;"></div>
      <div id="hl" style="position:fixed;display:none;border:2.5px solid #38bdf8;border-radius:6px;background:rgba(56,189,248,.16);box-shadow:0 0 0 2px rgba(15,23,42,.6);transition:all .06s ease-out;"></div>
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

  async function scanVisiblePageElements() {
    if (!IS_TOP_WINDOW) return;
    showResultToast({ ok: false, info: true, source: "扫描全页", error: "⏳ 正在扫描当前页面中的图片、画布与 SVG…" });
    const candidates = Array.from(document.querySelectorAll("img, canvas, svg")).filter((el) => {
      if (isOwnUiNode(el)) return false;
      const r = el.getBoundingClientRect();
      const inView = r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
      return inView && r.width >= 48 && r.height >= 48;
    });

    candidates.sort((a, b) => {
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return Math.abs(ra.width / ra.height - 1) - Math.abs(rb.width / rb.height - 1);
    });

    for (const el of candidates.slice(0, 25)) {
      try {
        const payload = await extractElementPayload(el);
        const res = await requestDecode(payload, "自动扫全页", true);
        if (res && res.ok && res.text) {
          showResultToast({ ok: true, text: res.text, source: "当前页面识别" });
          return;
        }
      } catch (_) {}
    }

    showResultToast({
      ok: false,
      error: `已扫描页面可视区域 ${Math.min(candidates.length, 25)} 个元素，未检测到二维码。可右键图片选择「扫描此二维码」或点右上角扩展图标粘贴截图。`
    });
  }

  // ============================================================
  // 5. 悬停扫码胶囊（仅顶层、前缘+尾触发节流 + mouseover 双保险）
  // ============================================================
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

  function positionHoverHost(host, el) {
    const r = el.getBoundingClientRect();
    const top = Math.max(6, Math.min(window.innerHeight - 36, r.top + 8));
    const left = Math.max(6, Math.min(window.innerWidth - 108, r.right - 100));
    host.style.top = top + "px";
    host.style.left = left + "px";
  }

  function showHoverScanButton(el) {
    if (!shouldShowHoverOnCurrentSite()) return;
    if (document.getElementById(HOST_PICKER_ID)) return;

    clearTimeout(hoverHideTimer);
    hoverTarget = el;

    let host = document.getElementById(HOST_HOVER_ID);
    if (!host) {
      host = document.createElement("div");
      host.id = HOST_HOVER_ID;
      host.style.cssText = "position:fixed;z-index:2147483645;";
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = `
        <div style="display:inline-flex;align-items:center;border-radius:999px;overflow:hidden;border:1px solid rgba(56,189,248,.75);background:rgba(15,23,42,.92);box-shadow:0 4px 14px rgba(0,0,0,.42);backdrop-filter:blur(6px);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;">
          <button id="fab" type="button" style="display:inline-flex;align-items:center;gap:4px;padding:4px 8px 4px 9px;border:none;background:transparent;color:#e0f2fe;font-size:12px;font-weight:600;line-height:1.2;cursor:pointer;">🔍 扫码</button>
          <button id="fabDis" type="button" title="在当前网站停用 QRScanner" style="border:none;border-left:1px solid rgba(56,189,248,.35);background:transparent;color:#94a3b8;font-size:12px;line-height:1.2;padding:4px 7px;cursor:pointer;">✕</button>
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
      btnDis.addEventListener("click", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const h = getCurrentHost();
        if (h) {
          await QRRules.addDisabledSite(h);
          removeHoverUi();
          showResultToast({
            ok: false,
            info: true,
            source: "已停用",
            error: `已在本站（${h}）停用 QRScanner 悬停按钮，可随时点击浏览器右上角扩展图标恢复。`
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
  // 6. 消息接收、Alt+右键秒扫与悬停事件
  // ============================================================
  if (chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || !msg.type) return false;
      if (msg.type === "SHOW_TOAST" && IS_TOP_WINDOW) {
        showResultToast(msg);
        sendResponse({ ok: true });
        return false;
      }
      if (msg.type === "START_PICKER" && IS_TOP_WINDOW) {
        startElementPicker();
        sendResponse({ ok: true });
        return false;
      }
      if (msg.type === "SCAN_VISIBLE_PAGE" && IS_TOP_WINDOW) {
        scanVisiblePageElements();
        sendResponse({ ok: true });
        return false;
      }
      return false;
    });
  }

  if (IS_TOP_WINDOW) {
    window.addEventListener("message", (e) => {
      const data = e && e.data;
      if (!data || data[MSG_TAG] !== true) return;
      if (data.type === "SCAN_START") {
        showResultToast({
          ok: false,
          info: true,
          source: data.source || "iframe 识别",
          error: "⏳ 正在本地离线解码中…"
        });
      } else if (data.type === "SCAN_RESULT") {
        if (data.ok && data.text) {
          showResultToast({ ok: true, text: data.text, source: data.source || "iframe 识别" });
        } else {
          showResultToast({ ok: false, error: data.error || "未在此图片中识别到二维码。" });
        }
      }
    });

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
  }

  window.addEventListener(
    "contextmenu",
    (e) => {
      if (!e.altKey) return;
      if (isCurrentSiteDisabled()) return;
      const hit = findScannableAtPoint(e.clientX, e.clientY);
      if (hit) {
        e.preventDefault();
        e.stopPropagation();
        scanSingleElement(hit, "Alt+右键秒扫");
      }
    },
    true
  );
})();
