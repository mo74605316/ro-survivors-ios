import Foundation
import WebKit

/// Dual-layer Overlay File System served via custom URL scheme `rogame://app/...`.
///
/// Resolution order:
///   1. Check `.deleted_files.json` tombstones (return 404 if explicitly deleted by a patch)
///   2. `Documents/patch_active/<relPath>` (hot-update overlay layer)
///   3. `Bundle.main/WebBundle/<relPath>`  (read-only factory base bundle)
///
/// Adds accurate MIME types, Content-Length, and permissive CORS headers so ES Modules,
/// PixiJS sprite atlases, and WebAudio tracks load seamlessly.
final class OverlaySchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "rogame"

    private let patchActiveURL: URL
    private let webBundleURL: URL?
    private let deletedFiles: Set<String>

    private let ioQueue = DispatchQueue(label: "com.rosurvivors.overlay.io", qos: .userInitiated, attributes: .concurrent)
    private let stateLock = NSLock()
    private var stoppedTasks = Set<ObjectIdentifier>()

    override init() {
        let pm = PatchManager.shared
        self.patchActiveURL = pm.patchActiveURL
        self.webBundleURL = Bundle.main.url(forResource: "WebBundle", withExtension: nil)
        self.deletedFiles = pm.loadDeletedRegistry()
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let taskID = ObjectIdentifier(urlSchemeTask as AnyObject)
        guard let url = urlSchemeTask.request.url else {
            finishWithStatus(400, message: "Bad Request", url: URL(string: "rogame://app/")!, task: urlSchemeTask, taskID: taskID)
            return
        }

        // Handle CORS preflight cleanly
        if urlSchemeTask.request.httpMethod?.uppercased() == "OPTIONS" {
            deliver(data: Data(), mimeType: "text/plain", statusCode: 204, url: url, task: urlSchemeTask, taskID: taskID)
            return
        }

        var relPath = url.path
        while relPath.hasPrefix("/") {
            relPath.removeFirst()
        }
        // Guard against root-relative shifts like `rogame://build/main.js` where the first segment became `host`
        if let host = url.host, !host.isEmpty, host.lowercased() != "app" {
            relPath = relPath.isEmpty ? host : "\(host)/\(relPath)"
        }
        if relPath.isEmpty {
            relPath = "index.html"
        }

        // Lightweight native fallbacks in case navigator.sendBeacon or unintercepted GET hits them
        if relPath == "status.json" {
            let payload = Data("{\"state\":\"ok\"}".utf8)
            deliver(data: payload, mimeType: "application/json; charset=utf-8", statusCode: 200, url: url, task: urlSchemeTask, taskID: taskID)
            return
        }
        if relPath == "api/client-close" {
            let payload = Data("{\"ok\":true}".utf8)
            deliver(data: payload, mimeType: "application/json; charset=utf-8", statusCode: 200, url: url, task: urlSchemeTask, taskID: taskID)
            return
        }

        guard isSafePath(relPath) else {
            finishWithStatus(403, message: "Forbidden", url: url, task: urlSchemeTask, taskID: taskID)
            return
        }

        if deletedFiles.contains(relPath) {
            finishWithStatus(404, message: "Not Found", url: url, task: urlSchemeTask, taskID: taskID)
            return
        }

        let overlayCandidate = patchActiveURL.appendingPathComponent(relPath)
        let bundleCandidate = webBundleURL?.appendingPathComponent(relPath)

        ioQueue.async { [weak self] in
            guard let self = self, !self.isStopped(taskID) else { return }

            let fm = FileManager.default
            var chosenURL: URL?

            var isDir: ObjCBool = false
            if fm.fileExists(atPath: overlayCandidate.path, isDirectory: &isDir), !isDir.boolValue {
                chosenURL = overlayCandidate
            } else if let bundleURL = bundleCandidate,
                      fm.fileExists(atPath: bundleURL.path, isDirectory: &isDir),
                      !isDir.boolValue {
                chosenURL = bundleURL
            }

            guard let fileURL = chosenURL else {
                self.finishWithStatus(404, message: "Not Found", url: url, task: urlSchemeTask, taskID: taskID)
                return
            }

            do {
                let data = try Data(contentsOf: fileURL, options: .mappedIfSafe)
                let mime = Self.mimeType(for: relPath)
                self.deliver(data: data, mimeType: mime, statusCode: 200, url: url, task: urlSchemeTask, taskID: taskID)
            } catch {
                self.finishWithStatus(500, message: "Read Error", url: url, task: urlSchemeTask, taskID: taskID)
            }
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        let taskID = ObjectIdentifier(urlSchemeTask as AnyObject)
        stateLock.lock()
        stoppedTasks.insert(taskID)
        stateLock.unlock()
    }

    private func isStopped(_ taskID: ObjectIdentifier) -> Bool {
        stateLock.lock()
        let stopped = stoppedTasks.contains(taskID)
        stateLock.unlock()
        return stopped
    }

    private func clearStopped(_ taskID: ObjectIdentifier) {
        stateLock.lock()
        stoppedTasks.remove(taskID)
        stateLock.unlock()
    }

    private func deliver(data: Data, mimeType: String, statusCode: Int, url: URL, task: WKURLSchemeTask, taskID: ObjectIdentifier) {
        let headers: [String: String] = [
            "Content-Type": mimeType,
            "Content-Length": "\(data.count)",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "*",
            "Cache-Control": "no-cache",
        ]

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if self.isStopped(taskID) {
                self.clearStopped(taskID)
                return
            }
            if let response = HTTPURLResponse(url: url, statusCode: statusCode, httpVersion: "HTTP/1.1", headerFields: headers) {
                task.didReceive(response)
            }
            if !data.isEmpty {
                task.didReceive(data)
            }
            task.didFinish()
            self.clearStopped(taskID)
        }
    }

    private func finishWithStatus(_ code: Int, message: String, url: URL, task: WKURLSchemeTask, taskID: ObjectIdentifier) {
        deliver(data: Data(message.utf8), mimeType: "text/plain; charset=utf-8", statusCode: code, url: url, task: task, taskID: taskID)
    }

    private func isSafePath(_ path: String) -> Bool {
        if path.contains("\0") { return false }
        for part in path.split(separator: "/") {
            if part == ".." { return false }
        }
        return true
    }

    private static func mimeType(for path: String) -> String {
        let last = (path as NSString).lastPathComponent.lowercased()
        if last == "css2" { return "text/css; charset=utf-8" }
        let ext = (path as NSString).pathExtension.lowercased()
        switch ext {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "webmanifest": return "application/manifest+json; charset=utf-8"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "gif": return "image/gif"
        case "svg": return "image/svg+xml"
        case "ico": return "image/x-icon"
        case "mp3": return "audio/mpeg"
        case "ogg": return "audio/ogg"
        case "wav": return "audio/wav"
        case "m4a": return "audio/mp4"
        case "mp4": return "video/mp4"
        case "woff": return "font/woff"
        case "woff2": return "font/woff2"
        case "ttf": return "font/ttf"
        case "otf": return "font/otf"
        case "wasm": return "application/wasm"
        case "txt": return "text/plain; charset=utf-8"
        case "xml": return "application/xml; charset=utf-8"
        default: return "application/octet-stream"
        }
    }
}
