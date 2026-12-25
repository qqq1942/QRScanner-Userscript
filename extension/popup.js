/* global chrome, QRRules */
(function () {
  "use strict";

  const resBox = document.getElementById("resBox");
  const resTitle = document.getElementById("resTitle");
  const resContent = document.getElementById("resContent");
  const resOps = document.getElementById("resOps");
  const btnDismissRes = document.getElementById("btnDismissRes");

  const btnPick = document.getElementById("btnPick");
  const btnScanAll = document.getElementById("btnScanAll");
  const drop = document.getElementById("drop");
  const fileInput = document.getElementById("fileInput");

  const curHostBadge = document.getElementById("curHostBadge");
  const btnToggleSite = document.getElementById("btnToggleSite");
  const selHoverMode = document.getElementById("selHoverMode");
  const disabledChips = document.getElementById("disabledChips");
  const taDisabled = document.getElementById("taDisabled");
  const btnSaveDisabled = document.getElementById("btnSaveDisabled");
  const btnAddCurDisabled = document.getElementById("btnAddCurDisabled");
  const disabledTip = document.getElementById("disabledTip");

  const wlBox = document.getElementById("wlBox");
  const taWhitelist = document.getElementById("taWhitelist");
  const btnSaveWl = document.getElementById("btnSaveWl");
  const btnAddCurWl = document.getElementById("btnAddCurWl");
  const wlTip = document.getElementById("wlTip");

  const hlist = document.getElementById("hlist");
  const btnClear = document.getElementById("btnClear");

  let activeTab = null;
  let activeHost = "";
  let activePath = "/";

  function flashTip(el, msg) {
    el.textContent = msg;
    setTimeout(() => { el.textContent = ""; }, 1800);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
  }

  function showResult(ok, msg, badge) {
    resBox.style.display = "block";
    resBox.classList.toggle("err", !ok);
    resTitle.textContent = ok ? `✅ 识别成功（${badge || "扫描"}）` : `⚠️ ${badge || "提示"}`;
    resContent.textContent = msg || "";
    resOps.innerHTML = "";
    if (ok) {
      const bCopy = document.createElement("button");
      bCopy.className = "btn btn-p";
      bCopy.style.flex = "1";
      bCopy.type = "button";
      bCopy.textContent = "📋 复制内容";
      bCopy.addEventListener("click", () => {
        copyText(msg);
        bCopy.textContent = "✅ 已复制";
        setTimeout(() => { bCopy.textContent = "📋 复制内容"; }, 1500);
      });
      resOps.appendChild(bCopy);

      if (QRRules.isHttpUrl(msg)) {
        const bOpen = document.createElement("button");
        bOpen.className = "btn";
        bOpen.style.flex = "1";
        bOpen.type = "button";
        bOpen.textContent = "🔗 打开链接";
        bOpen.addEventListener("click", () => {
          chrome.tabs.create({ url: msg.trim() });
        });
        resOps.appendChild(bOpen);
      }
    }
  }

  async function renderRulesUi() {
    const settings = await QRRules.loadSettings();
    const disabled = activeHost
      ? QRRules.isSiteDisabledWithRules(settings.disabledSites, activeHost, activePath)
      : false;

    if (activeHost) {
      curHostBadge.textContent = (disabled ? "已禁用：" : "当前站：") + activeHost;
      curHostBadge.title = activeHost;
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

    selHoverMode.value = settings.hoverMode;
    wlBox.style.display = settings.hoverMode === "whitelist" ? "block" : "none";

    taDisabled.value = settings.disabledSites.join("\n");
    disabledChips.innerHTML = "";
    if (!settings.disabledSites.length) {
      const em = document.createElement("span");
      em.style.cssText = "font-size:11px;color:#64748b;";
      em.textContent = "暂未禁用任何网站";
      disabledChips.appendChild(em);
    } else {
      for (const r of settings.disabledSites) {
        const chip = document.createElement("span");
        chip.className = "chip";
        const label = document.createElement("span");
        label.textContent = r;
        const del = document.createElement("button");
        del.className = "chip-x";
        del.type = "button";
        del.title = "移除规则 " + r;
        del.textContent = "×";
        del.addEventListener("click", async () => {
          await QRRules.removeDisabledSite(r);
          await renderRulesUi();
          flashTip(disabledTip, "已移除");
        });
        chip.appendChild(label);
        chip.appendChild(del);
        disabledChips.appendChild(chip);
      }
    }

    taWhitelist.value = settings.hoverWhitelist.join("\n");
  }

  async function renderHistory() {
    const list = await QRRules.getHistory();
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
      mt.textContent = `${item.source || "扫描"} · ${QRRules.formatTime(item.time)}`;

      const ops = document.createElement("div");
      ops.className = "hops";
      const cBtn = document.createElement("button");
      cBtn.className = "hop";
      cBtn.type = "button";
      cBtn.textContent = "复制";
      cBtn.addEventListener("click", () => {
        copyText(item.text);
        cBtn.textContent = "已复制";
        setTimeout(() => { cBtn.textContent = "复制"; }, 1300);
      });
      ops.appendChild(cBtn);

      if (QRRules.isHttpUrl(item.text)) {
        const oBtn = document.createElement("button");
        oBtn.className = "hop";
        oBtn.type = "button";
        oBtn.textContent = "打开";
        oBtn.addEventListener("click", () => chrome.tabs.create({ url: item.text.trim() }));
        ops.appendChild(oBtn);
      }

      ft.appendChild(mt);
      ft.appendChild(ops);
      row.appendChild(tx);
      row.appendChild(ft);
      hlist.appendChild(row);
    }
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("读取图片文件失败"));
      reader.readAsDataURL(file);
    });
  }

  async function handleBlob(blob, label) {
    showResult(false, "正在本地离线解码…", "识别中");
    resBox.classList.remove("err");
    try {
      const dataUrl = await fileToDataUrl(blob);
      const res = await chrome.runtime.sendMessage({
        type: "DECODE_REQUEST",
        dataUrl,
        source: label,
        saveHistory: true
      });
      if (res && res.ok && res.text) {
        showResult(true, res.text, label);
        await renderHistory();
      } else {
        showResult(false, (res && res.error) || "未能从此图片中识别出二维码。", "未识别");
      }
    } catch (err) {
      showResult(false, err && err.message ? err.message : String(err), "解码出错");
    }
  }

  function sendCommandToActiveTab(type) {
    if (!activeTab || !activeTab.id) {
      showResult(false, "无法获取当前标签页，请右键图片扫描或直接 Ctrl+V 粘贴截图。", "提示");
      return;
    }
    chrome.tabs.sendMessage(activeTab.id, { type }, () => {
      if (chrome.runtime.lastError) {
        showResult(
          false,
          "当前页面受浏览器安全策略限制（如 CSP: sandbox 图床直链或内部页面），请直接右键图片选择「🔍 扫描此二维码」，或在此处 Ctrl+V 粘贴截图。",
          "无法注入页面"
        );
      } else {
        window.close();
      }
    });
  }

  btnDismissRes.addEventListener("click", async () => {
    resBox.style.display = "none";
    await QRRules.clearLastResult();
  });

  btnPick.addEventListener("click", () => sendCommandToActiveTab("START_PICKER"));
  btnScanAll.addEventListener("click", () => sendCommandToActiveTab("SCAN_VISIBLE_PAGE"));

  btnToggleSite.addEventListener("click", async () => {
    const res = await QRRules.toggleSiteDisabled(activeHost, activePath);
    await renderRulesUi();
    flashTip(disabledTip, res.disabled ? "已禁用当前站" : "已恢复当前站");
  });

  selHoverMode.addEventListener("change", async () => {
    const mode = await QRRules.saveHoverMode(selHoverMode.value);
    wlBox.style.display = mode === "whitelist" ? "block" : "none";
  });

  btnSaveDisabled.addEventListener("click", async () => {
    await QRRules.saveDisabledSites(QRRules.parseRulesText(taDisabled.value));
    await renderRulesUi();
    flashTip(disabledTip, "已保存");
  });

  btnAddCurDisabled.addEventListener("click", async () => {
    if (!activeHost) return;
    await QRRules.addDisabledSite(activeHost);
    await renderRulesUi();
    flashTip(disabledTip, "已禁用当前站");
  });

  btnSaveWl.addEventListener("click", async () => {
    await QRRules.saveHoverWhitelist(QRRules.parseRulesText(taWhitelist.value));
    await renderRulesUi();
    flashTip(wlTip, "已保存");
  });

  btnAddCurWl.addEventListener("click", async () => {
    if (!activeHost) return;
    const settings = await QRRules.loadSettings();
    if (!settings.hoverWhitelist.includes(activeHost)) {
      settings.hoverWhitelist.push(activeHost);
    }
    await QRRules.saveHoverWhitelist(settings.hoverWhitelist);
    await renderRulesUi();
    flashTip(wlTip, "已加入白名单");
  });

  btnClear.addEventListener("click", async () => {
    await QRRules.clearHistory();
    await renderHistory();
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

  window.addEventListener("paste", (e) => {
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
  });

  async function init() {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      activeTab = tabs && tabs[0] ? tabs[0] : null;
      if (activeTab && activeTab.url && /^https?:/i.test(activeTab.url)) {
        const u = new URL(activeTab.url);
        activeHost = u.hostname.toLowerCase();
        activePath = u.pathname.toLowerCase();
      }
    } catch (_) {}

    const params = new URLSearchParams(location.search);
    const forceShowLast = params.get("mode") === "result";
    const last = await QRRules.getLastResult();
    if (last && (forceShowLast || (last.time && Date.now() - last.time <= 30000))) {
      showResult(!!last.ok, last.ok ? last.text : last.error, last.source || "右键菜单识别");
    }

    await renderRulesUi();
    await renderHistory();
  }

  init();
})();
