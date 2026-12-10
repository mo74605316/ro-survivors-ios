import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        // Immediately initialize Documents/README_ROSurvivors.txt, saves/, and patch_active/
        PatchManager.shared.ensureDirectoriesExist()

        let win = UIWindow(frame: UIScreen.main.bounds)
        win.backgroundColor = .black
        win.rootViewController = GameViewController()
        win.makeKeyAndVisible()
        self.window = win
        return true
    }

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        UIDevice.current.userInterfaceIdiom == .pad ? .all : .allButUpsideDown
    }
}
