import UIKit
import WebKit

final class GameViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, UIScrollViewDelegate {
    private var webView: WKWebView!
    private var pendingPatchOutcome: PatchOutcome = .none
    private var hasPresentedPatchAlert = false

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

        // 2. Configure WKWebView with Dual-Layer Overlay FS + Independent Save Vault
        let config = WKWebViewConfiguration()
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

        // 3. Create fullscreen, non-bouncing WKWebView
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

        view.addSubview(wv)
        self.webView = wv

        // 4. Load game entry via custom scheme (Traditional Chinese default)
        if let startURL = URL(string: "\(OverlaySchemeHandler.scheme)://app/index.html#playinnow-ro-zh-tw") {
            wv.load(URLRequest(url: startURL))
        }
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
        // Keep internal rogame:// navigation inside WKWebView; block stray external links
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
