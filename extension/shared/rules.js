/* global chrome */
(function (root) {
  "use strict";

  const HISTORY_KEY = "qrscanner_history_v1";
  const HOVER_MODE_KEY = "qrscanner_hover_mode_v1"; // smart | whitelist | off
  const DISABLED_SITES_KEY = "qrscanner_disabled_sites_v1";
  const HOVER_WHITELIST_KEY = "qrscanner_hover_whitelist_v1";
  const LAST_RESULT_KEY = "qrscanner_last_result_v1";
  const MAX_HISTORY = 20;

  function normalizeRule(raw) {
    let s = String(raw || "").trim().toLowerCase();
    if (!s || s.startsWith("#")) return "";
    s = s.replace(/^https?:\/\//i, "");
    const qIdx = s.search(/[?#]/);
    if (qIdx !== -1) s = s.slice(0, qIdx);
    s = s.replace(/\/+$/, "");
    return s.trim();
  }

  function dedupeRules(rules) {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(rules) ? rules : []) {
      const r = normalizeRule(item);
      if (r && !seen.has(r)) {
        seen.add(r);
        out.push(r);
      }
    }
    return out;
  }

  function parseRulesText(text) {
    return dedupeRules(String(text || "").split(/[\r\n,，]+/));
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

  function isHttpUrl(text) {
    return /^https?:\/\/\S+$/i.test(String(text || "").trim());
  }

  function formatTime(ts) {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function isSiteDisabledWithRules(rules, host, pathname) {
    for (const rule of Array.isArray(rules) ? rules : []) {
      if (matchSiteRule(rule, host, pathname)) return true;
    }
    return false;
  }

  function shouldShowHover(settings, host, pathname) {
    if (!settings) return true;
    if (isSiteDisabledWithRules(settings.disabledSites, host, pathname)) return false;
    const mode = settings.hoverMode || "smart";
    if (mode === "off") return false;
    if (mode === "whitelist") {
      return (settings.hoverWhitelist || []).some((r) => matchSiteRule(r, host, pathname));
    }
    return true;
  }

  function storageGet(keys) {
    return new Promise((resolve) => {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get(keys, (res) => resolve(res || {}));
      } else {
        resolve({});
      }
    });
  }

  function storageSet(obj) {
    return new Promise((resolve) => {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set(obj, () => resolve());
      } else {
        resolve();
      }
    });
  }

  async function loadSettings() {
    const data = await storageGet([HOVER_MODE_KEY, DISABLED_SITES_KEY, HOVER_WHITELIST_KEY]);
    const mode = data[HOVER_MODE_KEY];
    return {
      hoverMode: mode === "whitelist" || mode === "off" ? mode : "smart",
      disabledSites: dedupeRules(data[DISABLED_SITES_KEY]),
      hoverWhitelist: dedupeRules(data[HOVER_WHITELIST_KEY])
    };
  }

  async function saveDisabledSites(rules) {
    const clean = dedupeRules(rules);
    await storageSet({ [DISABLED_SITES_KEY]: clean });
    return clean;
  }

  async function saveHoverWhitelist(rules) {
    const clean = dedupeRules(rules);
    await storageSet({ [HOVER_WHITELIST_KEY]: clean });
    return clean;
  }

  async function saveHoverMode(mode) {
    const valid = mode === "whitelist" || mode === "off" ? mode : "smart";
    await storageSet({ [HOVER_MODE_KEY]: valid });
    return valid;
  }

  async function addDisabledSite(rule) {
    const r = normalizeRule(rule);
    const settings = await loadSettings();
    if (!r) return settings.disabledSites;
    if (!settings.disabledSites.includes(r)) {
      settings.disabledSites.push(r);
    }
    return await saveDisabledSites(settings.disabledSites);
  }

  async function removeDisabledSite(rule) {
    const r = normalizeRule(rule);
    const settings = await loadSettings();
    const list = settings.disabledSites.filter((item) => item !== r);
    return await saveDisabledSites(list);
  }

  async function toggleSiteDisabled(host, pathname) {
    const h = String(host || "").trim().toLowerCase();
    if (!h) return { disabled: false, host: "" };
    const settings = await loadSettings();
    if (isSiteDisabledWithRules(settings.disabledSites, h, pathname)) {
      const remaining = settings.disabledSites.filter((r) => !matchSiteRule(r, h, pathname));
      await saveDisabledSites(remaining);
      return { disabled: false, host: h };
    }
    await addDisabledSite(h);
    return { disabled: true, host: h };
  }

  async function getHistory() {
    const data = await storageGet([HISTORY_KEY]);
    return Array.isArray(data[HISTORY_KEY]) ? data[HISTORY_KEY] : [];
  }

  async function saveHistory(text, source) {
    const clean = String(text || "").trim();
    if (!clean) return [];
    const list = (await getHistory()).filter((it) => it && it.text !== clean);
    list.unshift({
      text: clean,
      source: source || "扫描",
      time: Date.now()
    });
    const sliced = list.slice(0, MAX_HISTORY);
    await storageSet({ [HISTORY_KEY]: sliced });
    return sliced;
  }

  async function clearHistory() {
    await storageSet({ [HISTORY_KEY]: [] });
  }

  async function setLastResult(res) {
    await storageSet({ [LAST_RESULT_KEY]: res || null });
  }

  async function getLastResult() {
    const data = await storageGet([LAST_RESULT_KEY]);
    return data[LAST_RESULT_KEY] || null;
  }

  async function clearLastResult() {
    await storageSet({ [LAST_RESULT_KEY]: null });
  }

  root.QRRules = {
    HISTORY_KEY,
    HOVER_MODE_KEY,
    DISABLED_SITES_KEY,
    HOVER_WHITELIST_KEY,
    LAST_RESULT_KEY,
    MAX_HISTORY,
    normalizeRule,
    parseRulesText,
    matchSiteRule,
    isHttpUrl,
    formatTime,
    isSiteDisabledWithRules,
    shouldShowHover,
    loadSettings,
    saveDisabledSites,
    saveHoverWhitelist,
    saveHoverMode,
    addDisabledSite,
    removeDisabledSite,
    toggleSiteDisabled,
    getHistory,
    saveHistory,
    clearHistory,
    setLastResult,
    getLastResult,
    clearLastResult
  };
})(globalThis);
