import AuthenticationServices
import Capacitor
import Security
import UIKit

/// Native pieces with no official Capacitor plugin. JS side: src/native/vixi-shell.ts.
@objc(VixiShellPlugin)
public class VixiShellPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "VixiShellPlugin"
    public let jsName = "VixiShell"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "authenticate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureRemove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takePendingShare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPendingShare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setChrome", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPrivacyScreen", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pushSupported", returnType: CAPPluginReturnPromise)
    ]

    private var authSession: ASWebAuthenticationSession?
    private var pendingShare: JSObject?
    private var privacyEnabled = false
    private var privacyCover: UIView?

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(willResignActive), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(didBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    // MARK: Sign-in session

    /// Runs the identity provider's page in ASWebAuthenticationSession (shares Safari's cookies, so
    /// passkeys, saved passwords and an existing app.tavix.dev session work) and returns the
    /// `vixi://auth/callback` URL.
    @objc func authenticate(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = URL(string: raw),
              url.scheme == "https" || url.scheme == "http",
              let scheme = call.getString("callbackScheme"), !scheme.isEmpty else {
            call.reject("authenticate needs an http(s) url and a callbackScheme")
            return
        }
        DispatchQueue.main.async {
            self.authSession?.cancel()
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { [weak self] callbackURL, error in
                self?.authSession = nil
                if let callbackURL {
                    call.resolve(["url": callbackURL.absoluteString])
                } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                    call.reject("cancelled", "CANCELLED")
                } else {
                    call.reject(error?.localizedDescription ?? "Sign-in failed")
                }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            self.authSession = session
            if !session.start() {
                self.authSession = nil
                call.reject("Could not open the sign-in page")
            }
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }

    // MARK: Secure storage (Keychain)

    /// Tokens are only handed to the bundled bootstrap page, never to a remote page.
    private func fromBootstrap(_ call: CAPPluginCall, _ body: @escaping () -> Void) {
        DispatchQueue.main.async {
            let url = self.bridge?.webView?.url
            guard url?.scheme == "capacitor", url?.host == "localhost" else {
                call.reject("Not available on this page", "FORBIDDEN")
                return
            }
            body()
        }
    }

    private func keychainQuery(_ key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "dev.tavix.vixi.secure",
            kSecAttrAccount as String: key
        ]
    }

    @objc func secureGet(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("key required") }
        fromBootstrap(call) {
            var query = self.keychainQuery(key)
            query[kSecReturnData as String] = true
            query[kSecMatchLimit as String] = kSecMatchLimitOne
            var item: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &item)
            if status == errSecSuccess, let data = item as? Data, let value = String(data: data, encoding: .utf8) {
                call.resolve(["value": value])
            } else {
                call.resolve(["value": NSNull()])
            }
        }
    }

    @objc func secureSet(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), let value = call.getString("value") else {
            return call.reject("key and value required")
        }
        fromBootstrap(call) {
            let query = self.keychainQuery(key)
            SecItemDelete(query as CFDictionary)
            var add = query
            add[kSecValueData as String] = Data(value.utf8)
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let status = SecItemAdd(add as CFDictionary, nil)
            status == errSecSuccess ? call.resolve() : call.reject("Keychain error \(status)")
        }
    }

    @objc func secureRemove(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("key required") }
        fromBootstrap(call) {
            SecItemDelete(self.keychainQuery(key) as CFDictionary)
            call.resolve()
        }
    }

    // MARK: Shared content

    @objc func takePendingShare(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let share = self.pendingShare
            self.pendingShare = nil
            call.resolve(["share": share ?? NSNull()])
        }
    }

    @objc func setPendingShare(_ call: CAPPluginCall) {
        guard let share = call.getObject("share") else { return call.reject("share required") }
        DispatchQueue.main.async {
            self.pendingShare = share
            self.notifyListeners("share", data: [:], retainUntilConsumed: true)
            call.resolve()
        }
    }

    // MARK: Chrome and privacy

    @objc func setChrome(_ call: CAPPluginCall) {
        guard let hex = call.getString("color"), let color = UIColor(vixiHex: hex) else {
            return call.reject("color must be #rrggbb")
        }
        DispatchQueue.main.async {
            ShellChrome.shared.background = color
            self.bridge?.webView?.backgroundColor = color
            self.bridge?.webView?.scrollView.backgroundColor = color
        }
        call.resolve()
    }

    @objc func setPrivacyScreen(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.privacyEnabled = call.getBool("enabled") ?? false
        }
        call.resolve()
    }

    /// APNs needs no extra config file, unlike FCM on Android.
    @objc func pushSupported(_ call: CAPPluginCall) {
        call.resolve(["supported": true])
    }

    /// With the app lock on, cover the content before iOS takes the app-switcher snapshot.
    @objc private func willResignActive() {
        guard privacyEnabled, privacyCover == nil, let window = bridge?.viewController?.view.window else { return }
        let cover = UIView(frame: window.bounds)
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cover.backgroundColor = ShellChrome.shared.background
        let blur = UIVisualEffectView(effect: UIBlurEffect(style: .systemThickMaterial))
        blur.frame = cover.bounds
        blur.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cover.addSubview(blur)
        if let icon = UIImage(named: "ShellMark") {
            let mark = UIImageView(image: icon)
            mark.frame = CGRect(x: 0, y: 0, width: 72, height: 72)
            mark.center = CGPoint(x: cover.bounds.midX, y: cover.bounds.midY)
            mark.autoresizingMask = [.flexibleTopMargin, .flexibleBottomMargin, .flexibleLeftMargin, .flexibleRightMargin]
            cover.addSubview(mark)
        }
        window.addSubview(cover)
        privacyCover = cover
    }

    @objc private func didBecomeActive() {
        privacyCover?.removeFromSuperview()
        privacyCover = nil
    }
}

extension UIColor {
    convenience init?(vixiHex: String) {
        let hex = vixiHex.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "#", with: "")
        guard hex.count == 6, let value = UInt32(hex, radix: 16) else { return nil }
        self.init(
            red: CGFloat((value >> 16) & 0xFF) / 255,
            green: CGFloat((value >> 8) & 0xFF) / 255,
            blue: CGFloat(value & 0xFF) / 255,
            alpha: 1
        )
    }
}
