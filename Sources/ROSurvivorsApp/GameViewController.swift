import UIKit
import UniformTypeIdentifiers
import WebKit

final class GameViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, UIScrollViewDelegate, UIDocumentPickerDelegate {
    private enum PickerMode {
        case importSave
        case importPatch
    }

    private var webView: WKWebView?
    private var pendingPatchOutcome: PatchOutcome = .none
    private var hasPresentedPatchAlert = false
    private var activePickerMode: PickerMode?
    private var lastLaidOutSize: CGSize = .zero

    private lazy var vaultGearButton: UIButton = {
        let btn = UIButton(type: .system)
        btn.translatesAutoresizingMaskIntoConstraints = false
        btn.setTitle("⚙", for: .normal)
        btn.titleLabel?.font = .systemFont(ofSize: 16, weight: .bold)
        btn.setTitleColor(UIColor(white: 0.96, alpha: 0.92), for: .normal)
        btn.backgroundColor = UIColor(red: 0.08, green: 0.13, blue: 0.26, alpha: 0.58)
        btn.layer.cornerRadius = 17
        btn.layer.borderWidth = 1
        btn.layer.borderColor = UIColor(red: 0.62, green: 0.74, blue: 0.95, alpha: 0.45).cgColor
        btn.layer.shadowColor = UIColor.black.cgColor
        btn.layer.shadowOpacity = 0.35
        btn.layer.shadowRadius = 4
        btn.layer.shadowOffset = CGSize(width: 0, height: 2)
        btn.accessibilityLabel = "單機存檔與熱更新管理"
        btn.addTarget(self, action: #selector(onTapVaultGear), for: .touchUpInside)
        return btn
    }()

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { .all }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        UIDevice.current.userInterfaceIdiom == .pad ? .all : .allButUpsideDown
    }
    override var shouldAutorotate: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        // 1. Run startup hot-update verification & overlay merge BEFORE creating WKWebView
        pendingPatchOutcome = PatchManager.shared.processPendingPatchIfNeeded()

        // 2. Build WKWebView + Floating Native Save/Patch Gear Button
        rebuildAndLoadWebView()
        installFloatingVaultGear()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        presentPatchNotificationIfNeeded()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if let wv = webView, wv.frame != view.bounds {
            wv.frame = view.bounds
        }
        if view.bounds.size != lastLaidOutSize && view.bounds.width > 0 && view.bounds.height > 0 {
            lastLaidOutSize = view.bounds.size
            let js = "try{window.dispatchEvent(new Event('resize'));}catch(e){}"
            webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate(alongsideTransition: { [weak self] _ in
            guard let self = self else { return }
            self.webView?.frame = CGRect(origin: .zero, size: size)
        }, completion: { [weak self] _ in
            let js = "try{window.dispatchEvent(new Event('resize'));setTimeout(function(){window.dispatchEvent(new Event('resize'));},120);}catch(e){}"
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        })
    }

    // MARK: - WKWebView Setup & Live Reload

    private func rebuildAndLoadWebView() {
        if let old = webView {
            old.configuration.userContentController.removeScriptMessageHandler(forName: SaveVaultBridge.handlerName)
            old.navigationDelegate = nil
            old.uiDelegate = nil
            old.scrollView.delegate = nil
            old.removeFromSuperview()
            webView = nil
        }

        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.preferredContentMode = .mobile
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.allowsPictureInPictureMediaPlayback = false

        let schemeHandler = OverlaySchemeHandler()
        config.setURLSchemeHandler(schemeHandler, forURLScheme: OverlaySchemeHandler.scheme)

        let userContentController = WKUserContentController()
        let vault = SaveVaultBridge.shared
        userContentController.add(vault, name: SaveVaultBridge.handlerName)
        for script in vault.makeBootstrapUserScripts() {
            userContentController.addUserScript(script)
        }
        config.userContentController = userContentController

        let wv = WKWebView(frame: view.bounds, configuration: config)
        wv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        wv.isOpaque = true
        wv.backgroundColor = .black
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.allowsBackForwardNavigationGestures = false
        wv.allowsLinkPreview = false

        let sv = wv.scrollView
        sv.backgroundColor = .black
        sv.bounces = false
        sv.alwaysBounceVertical = false
        sv.alwaysBounceHorizontal = false
        sv.isScrollEnabled = false
        sv.showsVerticalScrollIndicator = false
        sv.showsHorizontalScrollIndicator = false
        sv.contentInsetAdjustmentBehavior = .never
        sv.minimumZoomScale = 1.0
        sv.maximumZoomScale = 1.0
        sv.delegate = self

        view.insertSubview(wv, at: 0)
        self.webView = wv

        if vaultGearButton.superview != nil {
            view.bringSubviewToFront(vaultGearButton)
        }

        if let startURL = URL(string: "\(OverlaySchemeHandler.scheme)://app/index.html#playinnow-ro-zh-tw") {
            wv.load(URLRequest(url: startURL))
        }
    }

    private func installFloatingVaultGear() {
        guard vaultGearButton.superview == nil else { return }
        view.addSubview(vaultGearButton)
        NSLayoutConstraint.activate([
            vaultGearButton.widthAnchor.constraint(equalToConstant: 34),
            vaultGearButton.heightAnchor.constraint(equalToConstant: 34),
            vaultGearButton.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 8),
            vaultGearButton.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -8),
        ])
    }

    // MARK: - Native Floating Save & Hot-Update Menu

    @objc private func onTapVaultGear() {
        let sheet = UIAlertController(
            title: "RO倖存者 · 單機檔案管理",
            message: "免電腦／免檔案 App 沙盒限制，直接管理存檔與熱更新",
            preferredStyle: .actionSheet
        )

        sheet.addAction(UIAlertAction(title: "📥 匯入存檔（local_save.json）", style: .default) { [weak self] _ in
            self?.presentDocumentPicker(for: .importSave)
        })

        sheet.addAction(UIAlertAction(title: "📤 匯出存檔（備份回電腦）", style: .default) { [weak self] _ in
            self?.exportCurrentSave()
        })

        sheet.addAction(UIAlertAction(title: "📦 套用熱更新（patch.zip）", style: .default) { [weak self] _ in
            self?.presentDocumentPicker(for: .importPatch)
        })

        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))

        if let pop = sheet.popoverPresentationController {
            pop.sourceView = vaultGearButton
            pop.sourceRect = vaultGearButton.bounds
            pop.permittedArrowDirections = [.down, .left]
        }

        present(sheet, animated: true)
    }

    private func presentDocumentPicker(for mode: PickerMode) {
        activePickerMode = mode
        let types: [UTType]
        switch mode {
        case .importSave:
            types = [.json, .plainText, .item]
        case .importPatch:
            types = [.zip, .archive, .item]
        }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
        picker.delegate = self
        picker.allowsMultipleSelection = false
        present(picker, animated: true)
    }

    private func exportCurrentSave() {
        guard let url = SaveVaultBridge.shared.exportSaveURL() else {
            showSimpleAlert(title: "尚無存檔", message: "尚未建立任何角色存檔，請先開始遊戲後再匯出。")
            return
        }
        let activity = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let pop = activity.popoverPresentationController {
            pop.sourceView = vaultGearButton
            pop.sourceRect = vaultGearButton.bounds
            pop.permittedArrowDirections = [.down, .left]
        }
        present(activity, animated: true)
    }

    // MARK: - UIDocumentPickerDelegate

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let pickedURL = urls.first, let mode = activePickerMode else { return }
        activePickerMode = nil

        switch mode {
        case .importSave:
            do {
                try SaveVaultBridge.shared.importSaveFile(from: pickedURL)
                let clearStaleJS = """
                try {
                  localStorage.removeItem('ro-survivors-session');
                  for (var i = localStorage.length - 1; i >= 0; i--) {
                    var k = localStorage.key(i);
                    if (k && (k.indexOf('ro-survivors-sync.') === 0 || k.indexOf('ro-survivors.run.v1.') === 0)) {
                      localStorage.removeItem(k);
                    }
                  }
                } catch (e) {}
                """
                if let wv = webView {
                    wv.evaluateJavaScript(clearStaleJS) { [weak self] _, _ in
                        DispatchQueue.main.async {
                            self?.rebuildAndLoadWebView()
                            self?.showSimpleAlert(title: "存檔匯入成功", message: "已套用新的 local_save.json 並重新載入遊戲進度！（舊存檔已備份為 saves/local_save.backup.json）")
                        }
                    }
                } else {
                    rebuildAndLoadWebView()
                    showSimpleAlert(title: "存檔匯入成功", message: "已套用新的 local_save.json 並重新載入遊戲進度！")
                }
            } catch {
                showSimpleAlert(title: "存檔匯入失敗", message: error.localizedDescription)
            }

        case .importPatch:
            let scoped = pickedURL.startAccessingSecurityScopedResource()
            defer {
                if scoped { pickedURL.stopAccessingSecurityScopedResource() }
            }
            do {
                let data = try Data(contentsOf: pickedURL)
                try data.write(to: PatchManager.shared.patchZipURL, options: .atomic)
                let outcome = PatchManager.shared.processPendingPatchIfNeeded()
                switch outcome {
                case .applied(let version, let fileCount, let deletedCount, let notes):
                    rebuildAndLoadWebView()
                    var msg = "已驗證並套用熱更新 v\(version)（\(fileCount) 筆異動檔案" + (deletedCount > 0 ? "、移除 \(deletedCount) 筆舊檔" : "") + "），遊戲已自動重載！"
                    if !notes.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        msg += "\n更新說明：\(notes)"
                    }
                    showSimpleAlert(title: "熱更新完成", message: msg)
                case .failed(let reason):
                    showSimpleAlert(
                        title: "熱更新驗證失敗（已自動回滾）",
                        message: "失敗原因：\(reason)\n原本穩定版本未受任何影響。"
                    )
                case .none:
                    showSimpleAlert(title: "未偵測到更新包", message: "無法讀取選取的 patch.zip。")
                }
            } catch {
                showSimpleAlert(title: "讀取更新包失敗", message: error.localizedDescription)
            }
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        activePickerMode = nil
    }

    private func showSimpleAlert(title: String, message: String) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "確定", style: .default))
        present(alert, animated: true)
    }

    // MARK: - Startup Patch Alert

    private func presentPatchNotificationIfNeeded() {
        guard !hasPresentedPatchAlert else { return }
        hasPresentedPatchAlert = true

        switch pendingPatchOutcome {
        case .none:
            break

        case .applied(let version, let fileCount, let deletedCount, let notes):
            var lines: [String] = ["遊戲資源已更新至最新版 v\(version)（套用 \(fileCount) 筆異動檔案" + (deletedCount > 0 ? "、移除 \(deletedCount) 筆舊檔" : "") + "）。"]
            if !notes.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                lines.append("更新內容：\(notes)")
            }
            let alert = UIAlertController(
                title: "熱更新完成",
                message: lines.joined(separator: "\n"),
                preferredStyle: .alert
            )
            alert.addAction(UIAlertAction(title: "開始遊戲", style: .default))
            present(alert, animated: true)

        case .failed(let reason):
            let message = """
            偵測到 patch.zip 驗證未通過，已自動熔斷並回滾維持原本穩定版本！

            失敗原因：\(reason)

            損毀的更新包已更名為 patch_corrupted.zip，請重新打包並放入正確的 patch.zip。
            """
            let alert = UIAlertController(
                title: "熱更新驗證失敗（已自動回滾）",
                message: message,
                preferredStyle: .alert
            )
            alert.addAction(UIAlertAction(title: "知道了", style: .default))
            present(alert, animated: true)
        }
    }

    // MARK: - UIScrollViewDelegate (Disable pinch zoom)

    func viewForZooming(in scrollView: UIScrollView) -> UIView? {
        nil
    }

    // MARK: - WKNavigationDelegate

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        if url.scheme == OverlaySchemeHandler.scheme || url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }

    // MARK: - WKUIDelegate (JS Dialogs & target=_blank)

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url, url.scheme == OverlaySchemeHandler.scheme {
            webView.load(navigationAction.request)
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "確定", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "確定", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { tf in tf.text = defaultText }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "確定", style: .default) { _ in
            completionHandler(alert.textFields?.first?.text)
        })
        present(alert, animated: true)
    }
}
