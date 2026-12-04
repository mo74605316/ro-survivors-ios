# RO Survivors (Capacitor Native iOS)

以最新 PC 本地端 (`dist/`) 為唯讀內建母版建立的原生 iOS Capacitor 專案，支援完全離線遊玩、iOS「檔案」App 存檔互通與雙層熱更新協議。

## 特色與架構

- **原生離線讀寫層 (`www/offline_io.js`)**：不覆寫全域 `window.fetch`，直接承接遊戲內部 API 呼叫並透過 `@capacitor/filesystem` 讀寫 `Directory.Documents/local_save.json`（首次啟動自動建立，與 PC 版多帳號存檔 1:1 互通）。
- **iOS「檔案」App 共享**：`Info.plist` 啟用 `UIFileSharingEnabled = YES` 與 `LSSupportsOpeningDocumentsInPlace = YES`，安裝後於「檔案 → 我的 iPhone → RO Survivors」即可直接存取 `local_save.json` 與 `patch/`。
- **雙層熱更新 (`www/bootstrap.js`)**：啟動時優先偵測 `Documents/patch/version.json`，若有較新版本則載入 `patch/` 內異動程式碼並透過 W3C Import Map 自動回退讀取內建母版與 `assets/`。
- **逃生按鈕**：登入頁／角色選單／大廳左下角顯示目前版號，**長按 1.5 秒**即可清除 `Documents/patch/` 還原為內建母版（不影響角色存檔）。

## 日常熱更新流程

1. 於 PC 端完成修改並驗證 `d:\RO倖存者\dist\`。
2. 執行 `python build_patch.py`，產出 `patch.zip`。
3. 將 `patch.zip` 傳到 iPhone「檔案 → 我的 iPhone → RO Survivors」，點一下自動解壓為 `patch/` 資料夾，重啟 App 即套用更新。
