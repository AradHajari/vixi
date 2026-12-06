import AuthenticationServices
import Capacitor
import Security
import UIKit
import UserNotifications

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
        CAPPluginMethod(name: "pushSupported", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scanDocument", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "addLocationReminder", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listLocationReminders", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeLocationReminder", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "storeAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "storeProducts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "storePurchase", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "storePending", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "storeRestore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "storeFinish", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "storeManage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBadge", returnType: CAPPluginReturnPromise)
    ]

    private var authSession: ASWebAuthenticationSession?
    private var pendingShare: JSObject?
    private var privacyEnabled = false
    private var privacyCover: UIView?
    private let scanner = DocumentScanner()

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(willResignActive), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(didBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(shareArrived), name: ShareInbox.arrived, object: nil)
        DispatchQueue.main.async {
            self.takeInboxShare()
            // The plugin lives as long as the bridge, so holding it here is fine.
            StoreKitBridge.shared.start {
                self.notifyListeners("storePurchase", data: [:], retainUntilConsumed: true)
            }
        }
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

    /// The app icon's "needs you" count: requests waiting for an answer.
    @objc func setBadge(_ call: CAPPluginCall) {
        let count = max(0, call.getInt("count") ?? 0)
        UNUserNotificationCenter.current().setBadgeCount(count) { _ in call.resolve() }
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
        takeInboxShare()
    }

    @objc private func shareArrived() {
        DispatchQueue.main.async { self.takeInboxShare() }
    }

    /// Content from the share extension (ShareInbox) becomes the pending share for a new chat.
    private func takeInboxShare() {
        guard let (item, files) = ShareInbox.drain() else { return }
        var share = JSObject()
        if let text = item.text { share["text"] = text }
        if let url = item.url { share["url"] = url }
        if let title = item.title { share["title"] = title }
        if !files.isEmpty {
            share["files"] = files.map { file, data -> JSObject in
                ["name": file.name, "mimeType": file.mimeType, "data": data.base64EncodedString()]
            }
        }
        pendingShare = share
        notifyListeners("share", data: [:], retainUntilConsumed: true)
    }

    private var presenter: UIViewController? {
        var top = bridge?.viewController
        while let next = top?.presentedViewController { top = next }
        return top
    }

    // MARK: Document scanner

    @objc func scanDocument(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let presenter = self.presenter else { return call.reject("No window to show the scanner in") }
            guard DocumentScanner.isSupported else {
                LocationReminders.inform(on: presenter, title: "Scanning is not available", message: "This device has no camera Vixi can scan with.")
                return call.reject("Document scanning is not available on this device", "UNAVAILABLE")
            }
            guard !self.scanner.isScanning else { return call.reject("A scan is already open", "BUSY") }
            self.scanner.present(from: presenter) { outcome in
                switch outcome {
                case .scanned(let name, let pdf):
                    call.resolve(["file": ["name": name, "mimeType": "application/pdf", "data": pdf.base64EncodedString()]])
                case .cancelled:
                    call.resolve(["file": NSNull()])
                case .failed(let message):
                    if let presenter = self.presenter {
                        LocationReminders.inform(on: presenter, title: "The scan did not work", message: message)
                    }
                    call.reject(message, "FAILED")
                }
            }
        }
    }

    // MARK: Location reminders

    @objc func addLocationReminder(_ call: CAPPluginCall) {
        guard let raw = call.getObject("reminder"), let title = raw["title"] as? String, !title.isEmpty else {
            return call.reject("reminder.title required")
        }
        let latitude = (raw["latitude"] as? NSNumber)?.doubleValue
        let longitude = (raw["longitude"] as? NSNumber)?.doubleValue
        let place = (raw["place"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        guard place != nil || (latitude != nil && longitude != nil) else { return call.reject("reminder.place or coordinates required") }
        let radius = min(5000, max(100, (raw["radius"] as? NSNumber)?.doubleValue ?? 200))
        let request = LocationReminders.Request(
            title: String(title.prefix(120)),
            body: (raw["body"] as? String).map { String($0.prefix(500)) },
            place: place.map { String($0.prefix(300)) },
            latitude: latitude,
            longitude: longitude,
            radius: radius,
            leave: (raw["when"] as? String) == "leave"
        )
        Task { @MainActor in
            guard let presenter = self.presenter else { return call.reject("No window to ask in") }
            do {
                let stored = try await LocationReminders.shared.add(request, presenter: presenter)
                call.resolve(["reminder": stored.map { $0.json } ?? NSNull()])
            } catch LocationReminders.Failure.notFound(let query) {
                LocationReminders.inform(on: presenter, title: "Place not found", message: "Vixi could not find “\(query)”. Ask Vixi again with a full address.")
                call.reject("Place not found", "NOT_FOUND")
            } catch LocationReminders.Failure.limit {
                LocationReminders.inform(on: presenter, title: "Too many reminders", message: "This iPhone keeps up to \(LocationReminders.limit) location reminders. Remove one in Vixi's app settings first.")
                call.reject("Too many location reminders", "LIMIT")
            } catch LocationReminders.Failure.permission(let what) {
                call.reject("No \(what) permission", "PERMISSION_DENIED")
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func listLocationReminders(_ call: CAPPluginCall) {
        Task { @MainActor in
            let reminders = (try? await LocationReminders.shared.all()) ?? []
            call.resolve(["reminders": reminders.map { $0.json }])
        }
    }

    @objc func removeLocationReminder(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { return call.reject("id required") }
        Task { @MainActor in
            LocationReminders.shared.remove(id: id)
            call.resolve()
        }
    }

    // MARK: In-app purchases (bootstrap page only)

    @objc func storeAvailable(_ call: CAPPluginCall) {
        fromBootstrap(call) { call.resolve(["store": "apple"]) }
    }

    @objc func storeProducts(_ call: CAPPluginCall) {
        let ids = call.getArray("ids", String.self) ?? []
        fromBootstrap(call) {
            Task { @MainActor in
                do {
                    call.resolve(["products": try await StoreKitBridge.shared.products(ids: ids)])
                } catch {
                    call.reject(error.localizedDescription, "UNAVAILABLE")
                }
            }
        }
    }

    @objc func storePurchase(_ call: CAPPluginCall) {
        guard let productId = call.getString("productId"), let token = call.getString("accountToken") else {
            return call.reject("productId and accountToken required")
        }
        fromBootstrap(call) {
            Task { @MainActor in
                do {
                    let purchase = try await StoreKitBridge.shared.purchase(productId: productId, accountToken: token)
                    call.resolve(["purchase": purchase ?? NSNull()])
                } catch is CancellationError {
                    call.reject("cancelled", "CANCELLED")
                } catch StoreKitBridge.Failure.unknownProduct {
                    call.reject("This plan is not available in the App Store right now.", "UNAVAILABLE")
                } catch {
                    call.reject(error.localizedDescription, "FAILED")
                }
            }
        }
    }

    @objc func storePending(_ call: CAPPluginCall) {
        fromBootstrap(call) {
            Task { @MainActor in call.resolve(["purchases": await StoreKitBridge.shared.pending()]) }
        }
    }

    @objc func storeRestore(_ call: CAPPluginCall) {
        fromBootstrap(call) {
            Task { @MainActor in
                do {
                    call.resolve(["purchases": try await StoreKitBridge.shared.restore()])
                } catch {
                    call.reject(error.localizedDescription, "FAILED")
                }
            }
        }
    }

    @objc func storeFinish(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { return call.reject("id required") }
        fromBootstrap(call) {
            Task { @MainActor in
                await StoreKitBridge.shared.finish(id: id)
                call.resolve()
            }
        }
    }

    @objc func storeManage(_ call: CAPPluginCall) {
        fromBootstrap(call) {
            Task { @MainActor in
                await StoreKitBridge.shared.manage(in: self.bridge?.viewController?.view.window?.windowScene)
                call.resolve()
            }
        }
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
