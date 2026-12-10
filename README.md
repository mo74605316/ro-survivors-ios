# RO 倖存者（RO Survivors）— 一勞永逸熱更新版 iOS 原生殼

純 Swift + `WKWebView` 實作（零第三方依賴），內建 **雙層虛擬疊加檔案系統（Overlay FS）**、**獨立存檔保險箱（`Documents/saves/`）** 以及 **啟動 SHA-256 熱更新校驗與自動熔斷機制**。

---

## 一、核心架構

1. **雙層虛擬疊加檔案系統（`OverlaySchemeHandler`，`rogame://app/index.html`）**
   - 讀取優先順序：`Documents/patch_active/<相對路徑>`（熱更新覆蓋層）→ `WebBundle/<相對路徑>`（App 內建唯讀出廠底包）。
   - 支援刪除標記（`.deleted_files.json`）、完整 MIME Type 與 CORS 標頭。
2. **獨立存檔保險箱（`SaveVaultBridge` → `Documents/saves/`）**
   - 存檔檔案與 PC 版完全相容，支援雙向直接替換：
     - `Documents/saves/local_save.json`
     - `Documents/saves/local_presets.json`
     - `Documents/saves/localStorage_backup.json`
   - 即使套用熱更新或覆蓋失敗回滾，存檔資料永遠獨立安全不受影響。
3. **啟動完整性校驗與自動熔斷（`PatchManager` + `ZipExtractor`）**
   - 啟動時偵測 `Documents/patch.zip` → 解壓至隔離區 `Documents/patch_staging/` → 逐檔驗證 `patch_manifest.json` 內的檔案存在、Byte 大小與 `CryptoKit.SHA256`。
   - **全部通過**：原子合併覆蓋至 `Documents/patch_active/`、清除暫存與 `patch.zip`，彈出原生更新完成提示。
   - **任一失敗**：清空暫存區、將損毀包更名為 `Documents/patch_corrupted.zip` 避免無限重試，彈出原生錯誤警告並維持原穩定版本正常啟動。
4. **檔案 App 文件共享與直／橫雙向滿版**
   - `Info.plist` 已啟用 `UIFileSharingEnabled = YES` 與 `LSSupportsOpeningDocumentsInPlace = YES`。
   - 支援手機與平板 **直式（Portrait）與橫式（Landscape）自動旋轉**，旋轉時即時通知 PixiJS 3D 鏡頭與 HUD 重算尺寸，隱藏狀態列與 Home Indicator、停用捲動回彈與長按選字。

---

## 二、無 Mac 透過 GitHub Actions 產出 `.ipa`

1. 在本機先執行出廠底包初始化（確保 `WebBundle/` 已同步最新且不含 `bak/`）：
   ```powershell
   python "d:\RO倖存者\_iap Work\build_patch.py" --init-base
   ```
2. 在 GitHub 建立一個 **Private Repository**（例如 `ro-survivors-ios`）。
3. 將 `d:\RO倖存者\_iap Work\ios_app\` 內容推送至該倉庫的 `main` 分支：
   ```powershell
   cd "d:\RO倖存者\_iap Work\ios_app"
   git init -b main
   git add .
   git commit -m "Initial RO Survivors iOS hot-update shell"
   git remote add origin https://github.com/<你的帳號>/<你的倉庫名>.git
   git push -u origin main
   ```
4. 開啟 GitHub 倉庫的 **Actions** 分頁，等待 **Build Unsigned iOS IPA (RO Survivors)** 執行完成（約 3–5 分鐘），下載 Artifacts 中的 **`ROSurvivors-iOS-ipa`** 解壓取得 `ROSurvivors-iOS.ipa`。
5. 使用 **Sideloadly / AltStore / TrollStore** 將 `ROSurvivors-iOS.ipa` 自簽安裝至 iPad / iPhone。

---

## 三、日後免重編 `.ipa` 增量熱更新流程

1. PC 端修改完 `d:\RO倖存者\dist\` 後，執行：
   ```powershell
   python "d:\RO倖存者\_iap Work\build_patch.py" --notes "本次更新說明"
   ```
2. 腳本會自動比對 `base_manifest.json` 的 SHA-256，只將異動檔案與 `patch_manifest.json` 壓縮成 `d:\RO倖存者\_iap Work\dist_patch\patch.zip`。
3. 透過 AirDrop / iCloud Drive / 傳輸線將 `patch.zip` 放入 iPad / iPhone 的 **「檔案 App → 我的 iPad / iPhone → RO倖存者」** 根目錄。
4. 完整關閉並重新開啟「RO倖存者」App，即自動驗證並套用更新！

## 四、PC ↔ iOS 存檔互通

- 開啟 iOS **「檔案 App → 我的 iPad / iPhone → RO倖存者 → saves」**，將 PC 的 `local_save.json` 覆蓋進去（或直接丟進 `RO倖存者` 根目錄，App 下次啟動會自動搬移備份至 `saves/local_save.json`）。
