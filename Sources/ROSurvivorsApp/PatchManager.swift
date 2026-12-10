import CryptoKit
import Foundation

struct PatchManifest: Codable {
    struct FileEntry: Codable {
        let path: String
        let size: Int
        let sha256: String
        let status: String?
    }

    let schema: Int?
    let version: String
    let build: Int?
    let baseVersion: String?
    let baseBuild: Int?
    let timestamp: String?
    let notes: String?
    let fileCount: Int?
    let deletedCount: Int?
    let totalBytes: Int?
    let files: [FileEntry]
    let deleted: [String]?
}

struct AppliedPatchInfo: Codable {
    let version: String
    let build: Int
    let timestamp: String
    let notes: String
    let appliedAt: String
}

enum PatchOutcome {
    case none
    case applied(version: String, fileCount: Int, deletedCount: Int, notes: String)
    case failed(reason: String)
}

/// Manages startup hot-update verification, atomic overlay merge, and circuit-breaker rollback.
///
/// Directory layout under App's `Documents/`:
///   - `Documents/saves/`              : Independent Save Vault (never touched by patches)
///   - `Documents/patch_active/`       : Live hot-update overlay layer (read before WebBundle)
///   - `Documents/patch_staging/`      : Isolated verification sandbox
///   - `Documents/patch.zip`           : User drop-in patch package via iOS Files App
///   - `Documents/patch_corrupted.zip` : Quarantined copy on failed verification
final class PatchManager {
    static let shared = PatchManager()

    let documentsURL: URL
    let savesDirURL: URL
    let patchActiveURL: URL
    let patchStagingURL: URL
    let patchZipURL: URL
    let patchCorruptedURL: URL
    let deletedRegistryURL: URL
    let patchInfoURL: URL

    private init() {
        let fm = FileManager.default
        let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first!
        self.documentsURL = docs
        self.savesDirURL = docs.appendingPathComponent("saves", isDirectory: true)
        self.patchActiveURL = docs.appendingPathComponent("patch_active", isDirectory: true)
        self.patchStagingURL = docs.appendingPathComponent("patch_staging", isDirectory: true)
        self.patchZipURL = docs.appendingPathComponent("patch.zip", isDirectory: false)
        self.patchCorruptedURL = docs.appendingPathComponent("patch_corrupted.zip", isDirectory: false)
        self.deletedRegistryURL = patchActiveURL.appendingPathComponent(".deleted_files.json", isDirectory: false)
        self.patchInfoURL = patchActiveURL.appendingPathComponent(".patch_info.json", isDirectory: false)
    }

    /// Ensures core directories exist (`saves/` and `patch_active/`) and writes a visible
    /// guide file in `Documents/` root so the iOS Files App immediately reveals the App folder.
    func ensureDirectoriesExist() {
        let fm = FileManager.default
        try? fm.createDirectory(at: savesDirURL, withIntermediateDirectories: true)
        try? fm.createDirectory(at: patchActiveURL, withIntermediateDirectories: true)

        let readmeURL = documentsURL.appendingPathComponent("README_ROSurvivors.txt", isDirectory: false)
        if !fm.fileExists(atPath: readmeURL.path) {
            let guide = """
            RO倖存者（iOS 單機熱更新版）檔案放置說明：

            1. 熱更新：將 PC 端產出的 patch.zip 直接放入本資料夾根目錄（或點擊遊戲左下角齒輪選單 → 套用熱更新），完整關閉並重新開啟 App 即自動進行 SHA-256 校驗與更新。
            2. 存檔互通：將 PC 版 local_save.json 放入 saves/ 資料夾中（或點擊遊戲左下角齒輪選單 → 匯入存檔 / 匯出存檔）。
            """
            try? Data(guide.utf8).write(to: readmeURL, options: .atomic)
        }
    }

    /// Reads the tombstone set of paths deleted by previous patches.
    func loadDeletedRegistry() -> Set<String> {
        guard let data = try? Data(contentsOf: deletedRegistryURL),
              let list = try? JSONDecoder().decode([String].self, from: data) else {
            return []
        }
        return Set(list)
    }

    /// Reads metadata of the last successfully applied patch, if any.
    func loadAppliedPatchInfo() -> AppliedPatchInfo? {
        guard let data = try? Data(contentsOf: patchInfoURL) else {
            return nil
        }
        return try? JSONDecoder().decode(AppliedPatchInfo.self, from: data)
    }

    /// Runs synchronously before WKWebView is created:
    ///   1. Checks for `Documents/patch.zip`
    ///   2. Extracts into isolated `Documents/patch_staging/`
    ///   3. Strictly verifies `patch_manifest.json` (existence + byte size + SHA-256)
    ///   4. On 100% pass: atomically merges into `Documents/patch_active/` and cleans up
    ///   5. On ANY failure: wipes `patch_staging/`, quarantines `patch.zip` -> `patch_corrupted.zip`,
    ///      leaves `patch_active/` untouched (automatic rollback).
    func processPendingPatchIfNeeded() -> PatchOutcome {
        ensureDirectoriesExist()
        clearStalePatchIfBundleIsNewer()

        let fm = FileManager.default
        guard fm.fileExists(atPath: patchZipURL.path) else {
            return .none
        }

        do {
            // 1. Clean and create isolated staging directory
            if fm.fileExists(atPath: patchStagingURL.path) {
                try fm.removeItem(at: patchStagingURL)
            }
            try fm.createDirectory(at: patchStagingURL, withIntermediateDirectories: true)

            // 2. Extract patch.zip into patch_staging/
            try ZipExtractor.extract(zipURL: patchZipURL, to: patchStagingURL)

            // 3. Parse patch_manifest.json
            let manifestURL = patchStagingURL.appendingPathComponent("patch_manifest.json")
            guard fm.fileExists(atPath: manifestURL.path) else {
                throw PatchValidationError.missingManifest
            }
            let manifestData = try Data(contentsOf: manifestURL)
            let manifest = try JSONDecoder().decode(PatchManifest.self, from: manifestData)

            if let expectedCount = manifest.fileCount, expectedCount != manifest.files.count {
                throw PatchValidationError.fileCountMismatch(expected: expectedCount, actual: manifest.files.count)
            }

            // 4. Verify EVERY file in manifest (path safety + existence + exact byte size + SHA-256)
            for entry in manifest.files {
                let rel = normalizePath(entry.path)
                guard isSafeRelativePath(rel) else {
                    throw PatchValidationError.unsafePath(entry.path)
                }
                let stagedFileURL = patchStagingURL.appendingPathComponent(rel)
                var isDir: ObjCBool = false
                guard fm.fileExists(atPath: stagedFileURL.path, isDirectory: &isDir), !isDir.boolValue else {
                    throw PatchValidationError.missingFile(rel)
                }

                let attrs = try fm.attributesOfItem(atPath: stagedFileURL.path)
                let actualSize = (attrs[.size] as? NSNumber)?.intValue ?? -1
                guard actualSize == entry.size else {
                    throw PatchValidationError.sizeMismatch(path: rel, expected: entry.size, actual: actualSize)
                }

                let actualHash = try sha256Hex(of: stagedFileURL)
                guard actualHash.lowercased() == entry.sha256.lowercased() else {
                    throw PatchValidationError.hashMismatch(
                        path: rel,
                        expected: String(entry.sha256.prefix(12)),
                        actual: String(actualHash.prefix(12))
                    )
                }
            }

            let deletedList = (manifest.deleted ?? []).map(normalizePath)
            for rel in deletedList {
                guard isSafeRelativePath(rel) else {
                    throw PatchValidationError.unsafePath(rel)
                }
            }

            // 5. All checks passed! Atomically merge verified files into Documents/patch_active/
            var deletedSet = loadDeletedRegistry()

            for entry in manifest.files {
                let rel = normalizePath(entry.path)
                let srcURL = patchStagingURL.appendingPathComponent(rel)
                let dstURL = patchActiveURL.appendingPathComponent(rel)
                try fm.createDirectory(at: dstURL.deletingLastPathComponent(), withIntermediateDirectories: true)

                if fm.fileExists(atPath: dstURL.path) {
                    _ = try fm.replaceItemAt(dstURL, withItemAt: srcURL)
                } else {
                    try fm.moveItem(at: srcURL, to: dstURL)
                }
                deletedSet.remove(rel)
            }

            for rel in deletedList {
                let dstURL = patchActiveURL.appendingPathComponent(rel)
                if fm.fileExists(atPath: dstURL.path) {
                    try? fm.removeItem(at: dstURL)
                }
                deletedSet.insert(rel)
            }

            // Persist updated tombstone registry & applied patch info
            let sortedDeleted = Array(deletedSet).sorted()
            let deletedData = try JSONEncoder().encode(sortedDeleted)
            try deletedData.write(to: deletedRegistryURL, options: .atomic)

            let info = AppliedPatchInfo(
                version: manifest.version,
                build: manifest.build ?? 1,
                timestamp: manifest.timestamp ?? "",
                notes: manifest.notes ?? "",
                appliedAt: ISO8601DateFormatter().string(from: Date())
            )
            let infoData = try JSONEncoder().encode(info)
            try infoData.write(to: patchInfoURL, options: .atomic)

            // 6. Clean up staging & applied patch.zip
            try? fm.removeItem(at: patchStagingURL)
            try? fm.removeItem(at: patchZipURL)

            return .applied(
                version: manifest.version,
                fileCount: manifest.files.count,
                deletedCount: deletedList.count,
                notes: manifest.notes ?? ""
            )
        } catch {
            // Circuit Breaker: wipe staging, quarantine corrupted zip, keep existing patch_active untouched!
            try? fm.removeItem(at: patchStagingURL)
            if fm.fileExists(atPath: patchCorruptedURL.path) {
                try? fm.removeItem(at: patchCorruptedURL)
            }
            try? fm.moveItem(at: patchZipURL, to: patchCorruptedURL)
            return .failed(reason: error.localizedDescription)
        }
    }

    /// If a newly installed `.ipa` has a newer built-in `WebBundle` than an old sandbox `patch_active/`,
    /// automatically clears stale overlay files so old patches never shadow the new factory base.
    /// `Documents/saves/` is NEVER touched.
    private func clearStalePatchIfBundleIsNewer() {
        let fm = FileManager.default
        guard fm.fileExists(atPath: patchInfoURL.path),
              let webBundleIndex = Bundle.main.url(forResource: "WebBundle", withExtension: nil)?
                .appendingPathComponent("index.html"),
              let bundleAttrs = try? fm.attributesOfItem(atPath: webBundleIndex.path),
              let bundleDate = bundleAttrs[.modificationDate] as? Date,
              let patchAttrs = try? fm.attributesOfItem(atPath: patchInfoURL.path),
              let patchDate = patchAttrs[.modificationDate] as? Date else {
            return
        }
        if bundleDate > patchDate.addingTimeInterval(2) {
            if let items = try? fm.contentsOfDirectory(at: patchActiveURL, includingPropertiesForKeys: nil) {
                for item in items {
                    try? fm.removeItem(at: item)
                }
            }
        }
    }

    private func normalizePath(_ raw: String) -> String {
        raw.replacingOccurrences(of: "\\", with: "/")
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }

    private func isSafeRelativePath(_ path: String) -> Bool {
        if path.isEmpty || path.contains("\0") {
            return false
        }
        for comp in path.split(separator: "/", omittingEmptySubsequences: false) {
            if comp.isEmpty || comp == "." || comp == ".." {
                return false
            }
        }
        return true
    }

    private func sha256Hex(of fileURL: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: fileURL)
        defer { try? handle.close() }

        var hasher = SHA256()
        while autoreleasepool(invoking: {
            let chunk = handle.readData(ofLength: 262_144)
            if chunk.isEmpty {
                return false
            }
            hasher.update(data: chunk)
            return true
        }) {}

        let digest = hasher.finalize()
        return digest.map { String(format: "%02x", $0) }.joined()
    }
}

private enum PatchValidationError: LocalizedError {
    case missingManifest
    case fileCountMismatch(expected: Int, actual: Int)
    case unsafePath(String)
    case missingFile(String)
    case sizeMismatch(path: String, expected: Int, actual: Int)
    case hashMismatch(path: String, expected: String, actual: String)

    var errorDescription: String? {
        switch self {
        case .missingManifest:
            return "更新包缺少 patch_manifest.json 清單檔"
        case .fileCountMismatch(let expected, let actual):
            return "清單檔案數量不符（標示 \(expected) 檔，實際 \(actual) 檔）"
        case .unsafePath(let path):
            return "更新包內含非法路徑：\(path)"
        case .missingFile(let path):
            return "更新包缺少宣告檔案：\(path)"
        case .sizeMismatch(let path, let expected, let actual):
            return "檔案大小校驗失敗：\(path)（預期 \(expected) B，實際 \(actual) B）"
        case .hashMismatch(let path, let expected, let actual):
            return "SHA-256 校驗失敗：\(path)（預期 \(expected)…，實際 \(actual)…）"
        }
    }
}
