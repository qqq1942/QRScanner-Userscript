/* global chrome, importScripts, QRRules */
importScripts("shared/rules.js");

const OFFSCREEN_URL = "offscreen.html";
let creatingOffscreenPromise = null;

function registerContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "qrscanner-scan-image",
      title: "🔍 扫描此二维码",
      contexts: ["image"]
    });
    chrome.contextMenus.create({
      id: "qrscanner-pick-element",
      title: "🎯 点选网页二维码",
      contexts: ["page"]
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenus();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenus();
});

async function hasOffscreenDocument() {
  if (chrome.runtime && typeof chrome.runtime.getContexts === "function") {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
    });
    return contexts.length > 0;
  }
  return false;
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) return;
  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }
  creatingOffscreenPromise = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: ["BLOBS"],
      justification: "Offline QR code decoding with local ZXing-WASM and jsQR"
    })
    .catch((err) => {
      // 低版本无 getContexts 时，已存在文档会抛出此异常，可安全忽略
      if (!String(err && err.message ? err.message : err).includes("Only a single offscreen")) {
        throw err;
      }
    })
    .finally(() => {
      creatingOffscreenPromise = null;
    });
  await creatingOffscreenPromise;
}

async function decodeViaOffscreen(payload) {
  await ensureOffscreenDocument();
  return await chrome.runtime.sendMessage({
    target: "offscreen",
    type: "DECODE_IMAGE",
    imageUrl: payload.imageUrl || "",
    dataUrl: payload.dataUrl || ""
  });
}

function sendTabMessageSafe(tabId, message) {
  return new Promise((resolve) => {
    if (!tabId) {
      resolve(false);
      return;
    }
    chrome.tabs.sendMessage(tabId, message, () => {
      if (chrome.runtime.lastError) {
        resolve(false);
      } else {
        resolve(true);
      }
    });
  });
}

async function openResultPopupFallback() {
  // 优先尝试在当前工具栏图标打开 popup（用户在右键菜单点击手势下支持）
  if (chrome.action && typeof chrome.action.openPopup === "function") {
    try {
      await chrome.action.openPopup();
      return;
    } catch (_) {}
  }
  // 回退：独立小窗口展示结果（彻底免疫 CSP: sandbox 图床直链页）
  chrome.windows.create({
    url: chrome.runtime.getURL("popup.html?mode=result"),
    type: "popup",
    width: 440,
    height: 540
  });
}

async function deliverResultToTabOrPopup(tabId, result) {
  if (result.ok && result.text) {
    await QRRules.saveHistory(result.text, result.source || "右键菜单识别");
  }
  await QRRules.setLastResult({
    ok: !!result.ok,
    text: result.text || "",
    error: result.error || "",
    source: result.source || "右键菜单识别",
    time: Date.now()
  });

  const shownInTab = await sendTabMessageSafe(tabId, {
    type: "SHOW_TOAST",
    ok: !!result.ok,
    text: result.text || "",
    error: result.error || "",
    source: result.source || "右键菜单识别",
    info: false
  });

  if (!shownInTab) {
    await openResultPopupFallback();
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const tabId = tab && tab.id;
  if (info.menuItemId === "qrscanner-scan-image") {
    if (!info.srcUrl) return;
    await sendTabMessageSafe(tabId, {
      type: "SHOW_TOAST",
      ok: false,
      info: true,
      source: "右键菜单识别",
      error: "⏳ 正在本地离线解码中…"
    });
    try {
      const res = await decodeViaOffscreen({ imageUrl: info.srcUrl });
      await deliverResultToTabOrPopup(tabId, {
        ok: !!(res && res.ok),
        text: res && res.text ? res.text : "",
        error: res && res.error ? res.error : "未在此图片中识别到二维码。",
        source: "右键菜单识别"
      });
    } catch (err) {
      await deliverResultToTabOrPopup(tabId, {
        ok: false,
        text: "",
        error: err && err.message ? err.message : String(err),
        source: "右键菜单识别"
      });
    }
    return;
  }

  if (info.menuItemId === "qrscanner-pick-element") {
    const ok = await sendTabMessageSafe(tabId, { type: "START_PICKER" });
    if (!ok) {
      await QRRules.setLastResult({
        ok: false,
        text: "",
        error: "当前页面受浏览器安全策略限制，无法注入点选框。请直接右键图片选择「🔍 扫描此二维码」，或在本面板 Ctrl+V 粘贴截图。",
        source: "提示",
        time: Date.now()
      });
      await openResultPopupFallback();
    }
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "pick-element") return;
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs && tabs[0];
  if (!tab || !tab.id) return;

  if (tab.url) {
    try {
      const u = new URL(tab.url);
      const settings = await QRRules.loadSettings();
      if (QRRules.isSiteDisabledWithRules(settings.disabledSites, u.hostname, u.pathname)) {
        return;
      }
    } catch (_) {}
  }

  await sendTabMessageSafe(tab.id, { type: "START_PICKER" });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  if (msg.type === "OPEN_TAB") {
    const rawUrl = String(msg.url || "").trim();
    if (!QRRules.isHttpUrl(rawUrl)) {
      sendResponse({ ok: false, error: "仅支持打开 http/https 链接" });
      return false;
    }
    chrome.tabs.create({ url: rawUrl, active: true }, () => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ ok: true });
      }
    });
    return true;
  }
  if (msg.type !== "DECODE_REQUEST") return false;
  (async () => {
    try {
      const res = await decodeViaOffscreen({
        imageUrl: msg.imageUrl || "",
        dataUrl: msg.dataUrl || ""
      });
      if (res && res.ok && res.text && msg.saveHistory !== false) {
        await QRRules.saveHistory(res.text, msg.source || "扫描");
      }
      if (msg.saveLastResult) {
        await QRRules.setLastResult({
          ok: !!(res && res.ok),
          text: res && res.text ? res.text : "",
          error: res && res.error ? res.error : "未在此图片中识别到二维码。",
          source: msg.source || "扫描",
          time: Date.now()
        });
      }
      sendResponse(res || { ok: false, error: "解码无返回" });
    } catch (err) {
      sendResponse({
        ok: false,
        error: err && err.message ? err.message : String(err)
      });
    }
  })();
  return true;
});
