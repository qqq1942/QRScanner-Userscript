/* global chrome, ZXingWASM, jsQR */
(function () {
  "use strict";

  let zxingInitPromise = null;

  async function ensureZXingReady() {
    if (typeof ZXingWASM === "undefined") return false;
    if (!zxingInitPromise) {
      zxingInitPromise = (async () => {
        try {
          const wasmUrl = chrome.runtime.getURL("lib/zxing_reader.wasm");
          const resp = await fetch(wasmUrl);
          if (!resp.ok) throw new Error("加载本地 zxing_reader.wasm 失败: HTTP " + resp.status);
          const wasmBinary = await resp.arrayBuffer();
          await ZXingWASM.prepareZXingModule({
            overrides: { wasmBinary },
            fireImmediately: true
          });
          return true;
        } catch (err) {
          zxingInitPromise = null;
          console.warn("[QRScanner Offscreen] ZXing-WASM 初始化失败，将使用增强版 jsQR:", err);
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
    // 缩小圆点艺术码时启用高质量平滑，让圆点与白缝融合便于 jsQR 识别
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

    // 3. 3×3 暗像素膨胀（针对圆点艺术码）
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
    // 1. 先让 ZXing-WASM 直接解原始压缩图（对彩色渐变圆点艺术码最快最准）
    const directText = await tryZXingInput(blob);
    if (directText) return directText;

    // 2. 转 ImageBitmap / Image 后执行多尺度、通道与形态学增强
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

  async function fetchImageBlob(imageUrl) {
    if (imageUrl.startsWith("data:") || imageUrl.startsWith("blob:")) {
      const r = await fetch(imageUrl);
      if (!r.ok) throw new Error("读取图片数据失败 (HTTP " + r.status + ")");
      return await r.blob();
    }

    const attempts = [
      { credentials: "include" },
      { referrerPolicy: "no-referrer", credentials: "omit" }
    ];
    let lastErr = null;
    for (const init of attempts) {
      try {
        const resp = await fetch(imageUrl, init);
        if (resp.ok) {
          return await resp.blob();
        }
        lastErr = new Error("拉取图片失败 (HTTP " + resp.status + ")");
        if (resp.status !== 400 && resp.status !== 401 && resp.status !== 403) {
          break;
        }
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error("拉取图片失败");
  }

  async function handleDecodeMessage(msg) {
    try {
      let blob = null;
      if (msg.dataUrl) {
        const r = await fetch(msg.dataUrl);
        blob = await r.blob();
      } else if (msg.imageUrl) {
        blob = await fetchImageBlob(msg.imageUrl);
      } else {
        return { ok: false, error: "缺少图片数据或地址" };
      }

      const text = await decodeBlob(blob);
      if (text) {
        return { ok: true, text };
      }
      return { ok: false, error: "未在此图片中识别到二维码。" };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : String(err)
      };
    }
  }

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || msg.target !== "offscreen" || msg.type !== "DECODE_IMAGE") {
        return false;
      }
      handleDecodeMessage(msg).then(sendResponse);
      return true;
    });
  }

  // 供本地自动化测试直接挂载核心函数
  if (typeof globalThis !== "undefined") {
    globalThis.__qrOffscreenTestExports = {
      decodeBlob,
      decodeImageSource,
      decodeCanvas,
      ensureZXingReady,
      handleDecodeMessage
    };
  }
})();
