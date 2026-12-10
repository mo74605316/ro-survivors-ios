import Foundation
import WebKit

/// Independent Save Vault residing in `Documents/saves/`.
///
/// Decoupled completely from `Documents/patch_active/` and `WebBundle/` so hot updates
/// or overlay rollbacks can never overwrite or lose player progress.
///
/// Files managed (1:1 compatible with PC `local_server.py`):
///   - `Documents/saves/local_save.json`
///   - `Documents/saves/local_presets.json`
///   - `Documents/saves/localStorage_backup.json`
final class SaveVaultBridge: NSObject, WKScriptMessageHandler {
    static let shared = SaveVaultBridge()
    static let handlerName = "roSaveVault"

    private let ioQueue = DispatchQueue(label: "com.rosurvivors.savevault.io", qos: .utility)

    let savesDirURL: URL
    let saveFileURL: URL
    let presetsFileURL: URL
    let localStorageBackupURL: URL

    private var localStorageMap: [String: String] = [:]

    private override init() {
        let pm = PatchManager.shared
        self.savesDirURL = pm.savesDirURL
        self.saveFileURL = pm.savesDirURL.appendingPathComponent("local_save.json", isDirectory: false)
        self.presetsFileURL = pm.savesDirURL.appendingPathComponent("local_presets.json", isDirectory: false)
        self.localStorageBackupURL = pm.savesDirURL.appendingPathComponent("localStorage_backup.json", isDirectory: false)
        super.init()

        pm.ensureDirectoriesExist()
        migrateRootDropInFilesIfPresent()
        loadInitialLocalStorageBackup()
    }

    /// Convenience for users who drop a PC `local_save.json` or `local_presets.json` directly into
    /// the top-level `Documents/` folder via the iOS Files App.
    private func migrateRootDropInFilesIfPresent() {
        let fm = FileManager.default
        let docs = PatchManager.shared.documentsURL

        let migrations: [(URL, URL, URL)] = [
            (
                docs.appendingPathComponent("local_save.json"),
                saveFileURL,
                savesDirURL.appendingPathComponent("local_save.prev.json")
            ),
            (
                docs.appendingPathComponent("local_presets.json"),
                presetsFileURL,
                savesDirURL.appendingPathComponent("local_presets.prev.json")
            ),
        ]

        for (dropInURL, vaultURL, backupURL) in migrations {
            guard fm.fileExists(atPath: dropInURL.path) else { continue }
            guard let raw = try? Data(contentsOf: dropInURL),
                  (try? JSONSerialization.jsonObject(with: raw)) != nil else {
                continue
            }
            if fm.fileExists(atPath: vaultURL.path) {
                try? fm.removeItem(at: backupURL)
                try? fm.copyItem(at: vaultURL, to: backupURL)
            }
            do {
                try raw.write(to: vaultURL, options: .atomic)
                try? fm.removeItem(at: dropInURL)
            } catch {
                // Keep drop-in file untouched if write fails
            }
        }
    }

    private func loadInitialLocalStorageBackup() {
        guard let data = try? Data(contentsOf: localStorageBackupURL),
              let dict = try? JSONDecoder().decode([String: String].self, from: data) else {
            localStorageMap = [:]
            return
        }
        localStorageMap = dict
    }

    /// Produces `.atDocumentStart` WKUserScripts that synchronously hydrate `local_save.json`,
    /// `local_presets.json`, and `localStorage` BEFORE the game's ES module executes.
    func makeBootstrapUserScripts() -> [WKUserScript] {
        var scripts: [WKUserScript] = []

        let saveText = (try? String(contentsOf: saveFileURL, encoding: .utf8)) ?? ""
        let presetsText = (try? String(contentsOf: presetsFileURL, encoding: .utf8)) ?? ""
        let lsSnapshot: [String: String] = ioQueue.sync { self.localStorageMap }

        let payload: [String: Any] = [
            "saveText": saveText,
            "presetsText": presetsText,
            "localStorage": lsSnapshot,
        ]

        if let jsonData = try? JSONSerialization.data(withJSONObject: payload, options: []),
           var jsonStr = String(data: jsonData, encoding: .utf8) {
            jsonStr = jsonStr
                .replacingOccurrences(of: "</", with: "<\\/")
                .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
                .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
            let bootstrapSource = "window.__RO_NATIVE_VAULT__ = \(jsonStr);"
            scripts.append(
                WKUserScript(
                    source: bootstrapSource,
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: true
                )
            )
        }

        if let bridgeURL = Bundle.main.url(forResource: "native_offline_bridge", withExtension: "js"),
           let bridgeSource = try? String(contentsOf: bridgeURL, encoding: .utf8) {
            scripts.append(
                WKUserScript(
                    source: bridgeSource,
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: true
                )
            )
        }

        return scripts
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.handlerName,
              let body = message.body as? [String: Any],
              let op = body["op"] as? String else {
            return
        }

        switch op {
        case "writeSave":
            guard let text = body["data"] as? String else { return }
            let data = Data(text.utf8)
            ioQueue.async { [saveFileURL] in
                try? data.write(to: saveFileURL, options: .atomic)
            }

        case "writePresets":
            guard let text = body["data"] as? String else { return }
            let data = Data(text.utf8)
            ioQueue.async { [presetsFileURL] in
                try? data.write(to: presetsFileURL, options: .atomic)
            }

        case "setLocalStorageItem":
            guard let key = body["key"] as? String,
                  let value = body["value"] as? String else { return }
            ioQueue.async { [weak self] in
                guard let self = self else { return }
                self.localStorageMap[key] = value
                self.persistLocalStorageLocked()
            }

        case "removeLocalStorageItem":
            guard let key = body["key"] as? String else { return }
            ioQueue.async { [weak self] in
                guard let self = self else { return }
                self.localStorageMap.removeValue(forKey: key)
                self.persistLocalStorageLocked()
            }

        case "clearLocalStorage":
            ioQueue.async { [weak self] in
                guard let self = self else { return }
                self.localStorageMap.removeAll()
                self.persistLocalStorageLocked()
            }

        case "syncLocalStorage":
            guard let dict = body["data"] as? [String: String] else { return }
            ioQueue.async { [weak self] in
                guard let self = self else { return }
                self.localStorageMap = dict
                self.persistLocalStorageLocked()
            }

        default:
            break
        }
    }

    private func persistLocalStorageLocked() {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        if let data = try? encoder.encode(localStorageMap) {
            try? data.write(to: localStorageBackupURL, options: .atomic)
        }
    }

    // MARK: - Native Document Picker Import / Export Helpers

    enum VaultImportError: LocalizedError {
        case unreadableFile
        case invalidJSONFormat

        var errorDescription: String? {
            switch self {
            case .unreadableFile:
                return "無法讀取選取的檔案內容"
            case .invalidJSONFormat:
                return "檔案不是有效的 RO倖存者 local_save.json 存檔格式（缺少 accounts 或 doc 欄位）"
            }
        }
    }

    /// Validates and atomically imports a user-picked `local_save.json` into `Documents/saves/local_save.json`.
    func importSaveFile(from sourceURL: URL) throws {
        let scoped = sourceURL.startAccessingSecurityScopedResource()
        defer {
            if scoped { sourceURL.stopAccessingSecurityScopedResource() }
        }

        guard let raw = try? Data(contentsOf: sourceURL), !raw.isEmpty else {
            throw VaultImportError.unreadableFile
        }
        guard let obj = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
              (obj["accounts"] is [String: Any] || obj["doc"] is [String: Any]) else {
            throw VaultImportError.invalidJSONFormat
        }

        try ioQueue.sync {
            let fm = FileManager.default
            try? fm.createDirectory(at: savesDirURL, withIntermediateDirectories: true)

            let backupURL = savesDirURL.appendingPathComponent("local_save.backup.json", isDirectory: false)
            if fm.fileExists(atPath: saveFileURL.path) {
                try? fm.removeItem(at: backupURL)
                try? fm.copyItem(at: saveFileURL, to: backupURL)
            }
            try raw.write(to: saveFileURL, options: .atomic)

            // Clear stale session/sync cache keys so the newly imported account loads cleanly on reload
            let staleKeys = localStorageMap.keys.filter {
                $0 == "ro-survivors-session" || $0.hasPrefix("ro-survivors-sync.") || $0.hasPrefix("ro-survivors.run.v1.")
            }
            for k in staleKeys {
                localStorageMap.removeValue(forKey: k)
            }
            if let defAcct = obj["active_default"] as? String, !defAcct.isEmpty {
                localStorageMap["ro-last-username"] = defAcct
            }
            persistLocalStorageLocked()
        }
    }

    /// Flushes pending disk writes and returns the canonical `Documents/saves/local_save.json` URL if present.
    func exportSaveURL() -> URL? {
        ioQueue.sync {
            let fm = FileManager.default
            return fm.fileExists(atPath: saveFileURL.path) ? saveFileURL : nil
        }
    }
}
