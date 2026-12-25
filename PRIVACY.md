# 隐私政策 / Privacy Policy

最后更新日期 / Last Updated: 2026-12-25

## 简体中文

**QRScanner · 本地离线二维码扫描**（以下简称“本扩展”）尊重并严格保护您的隐私。

1. **100% 本地离线解码**：所有二维码图像解码均在您的浏览器本地通过内置的 `zxing-wasm` 与 `jsQR` 离线引擎完成。本扩展**不会**将任何图片、二维码内容、截图或浏览记录上传到开发者或任何第三方服务器。
2. **零数据收集**：本扩展不收集、不追踪、不出售任何个人身份信息、Cookie、浏览历史或遥测分析数据。
3. **本地存储用途**：仅使用浏览器自带的 `chrome.storage.local` 在您的设备本地保存以下偏好设置（卸载扩展后自动清除）：
   - 最近 20 条扫码历史记录（可随时一键清空）；
   - 悬停扫码按钮显示策略（智能显示 / 仅白名单 / 关闭）；
   - 您自定义的黑名单与白名单网站规则。
4. **权限说明**：
   - `contextMenus`：在浏览器右键菜单添加「扫描此二维码」与「点选网页二维码」入口；
   - `offscreen`：在扩展本地沙盒页面运行离线 `ZXing-WASM` 解码器；
   - `storage`：本地保存历史记录与网站规则；
   - `activeTab` 与 `<all_urls>`：仅在您主动扫码或拉取防盗链二维码图片进行本地解码时使用。

如有疑问，请通过 GitHub 仓库 Issues 联系作者：<https://github.com/qqq1942/QRScanner-Userscript/issues>

---

## English

**QRScanner · Offline QR Code Scanner** respects and protects your privacy.

1. **100% Local Offline Decoding**: All QR code decoding is performed locally inside your browser using bundled `zxing-wasm` and `jsQR` engines. No images, decoded contents, screenshots, or browsing data are ever uploaded to the developer or any third-party server.
2. **No Data Collection**: This extension does not collect, track, analyze, or sell any personal data, cookies, browsing history, or telemetry.
3. **Local Storage Only**: Only `chrome.storage.local` is used to store user preferences on your own device (automatically removed upon uninstall):
   - Up to 20 recent scan history items (can be cleared at any time);
   - Hover scan button mode (Smart / Whitelist / Off);
   - User-defined disabled-site and whitelist domain rules.
4. **Permissions Usage**:
   - `contextMenus`: Adds one-click QR scanning items to the browser context menu;
   - `offscreen`: Runs the bundled `ZXing-WASM` decoder offline inside an extension-owned page;
   - `storage`: Persists local history and site rules;
   - `activeTab` & `<all_urls>`: Used strictly when scanning QR elements or fetching hotlink-protected QR images locally for decoding.

Questions? Open an issue at <https://github.com/qqq1942/QRScanner-Userscript/issues>.
