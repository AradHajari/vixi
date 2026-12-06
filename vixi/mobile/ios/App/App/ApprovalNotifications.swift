import Foundation
import UIKit
import UserNotifications

/// Phone approvals on iOS (vixi/CONTRACT.md "Phone approvals"): the notification categories with
/// Approve / Deny / Reply, answering from the notification without opening the app, and withdrawing
/// a notification whose request closed elsewhere.
///
/// The notification center's delegate is set at launch, before any scene or WebView exists, because
/// an action like Approve launches the app in the background with no UI. Everything that is not an
/// approval action goes on to Capacitor's notification router (taps, foreground presentation),
/// which the bridge hands over in `VixiBridgeViewController.capacitorDidLoad`.
final class ApprovalNotifications: NSObject, UNUserNotificationCenterDelegate {
    static let shared = ApprovalNotifications()

    /// Capacitor's router (owned by the bridge).
    weak var forward: UNUserNotificationCenterDelegate?

    private enum Action {
        static let approve = "VIXI_APPROVE"
        static let deny = "VIXI_DENY"
        static let review = "VIXI_REVIEW"
        static let reply = "VIXI_REPLY"
        static let open = "VIXI_OPEN"
    }

    /// Our own follow-up notices ("already answered", "could not reach Vixi").
    private static let noticeCategory = "VIXI_APPROVAL_NOTICE"

    func install() {
        let center = UNUserNotificationCenter.current()
        center.setNotificationCategories(Self.categories())
        center.delegate = self
    }

    /// The categories the server names in `aps.category`. Approve and Reply need the phone unlocked
    /// (Face ID / passcode); Review and Open bring the app forward; Deny works from the lock screen.
    static func categories() -> Set<UNNotificationCategory> {
        let approve = UNNotificationAction(identifier: Action.approve, title: "Approve", options: [.authenticationRequired])
        let deny = UNNotificationAction(identifier: Action.deny, title: "Deny", options: [.destructive])
        let review = UNNotificationAction(identifier: Action.review, title: "Review", options: [.foreground])
        let reply = UNTextInputNotificationAction(
            identifier: Action.reply, title: "Reply", options: [.authenticationRequired],
            textInputButtonTitle: "Send", textInputPlaceholder: "Your answer")
        let open = UNNotificationAction(identifier: Action.open, title: "Open", options: [.foreground])
        return [
            UNNotificationCategory(identifier: "VIXI_APPROVAL", actions: [approve, deny], intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: "VIXI_APPROVAL_REVIEW", actions: [review, deny], intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: "VIXI_QUESTION", actions: [reply, open], intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: noticeCategory, actions: [], intentIdentifiers: [], options: []),
        ]
    }

    // MARK: UNUserNotificationCenterDelegate

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        if let forward, forward.responds(to: #selector(UNUserNotificationCenterDelegate.userNotificationCenter(_:willPresent:withCompletionHandler:))) {
            forward.userNotificationCenter?(center, willPresent: notification, withCompletionHandler: completionHandler)
        } else {
            completionHandler([.banner, .list, .sound, .badge])
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        let approvalId = info["approvalId"] as? String
        let category = response.notification.request.content.categoryIdentifier

        if category == Self.noticeCategory, let approvalId {
            openReview(approvalId)
            completionHandler()
            return
        }

        let decision: String?
        var text: String?
        switch response.actionIdentifier {
        case Action.approve: decision = "approve"
        case Action.deny: decision = "deny"
        case Action.reply:
            decision = "reply"
            text = (response as? UNTextInputNotificationResponse)?.userText.trimmingCharacters(in: .whitespacesAndNewlines)
        default: decision = nil
        }

        guard let decision, let approvalId, let token = info["actionToken"] as? String else {
            // A tap, Review or Open: Capacitor emits pushNotificationActionPerformed and the app
            // routes `vixi: "approval"` to the review screen.
            if let forward, forward.responds(to: #selector(UNUserNotificationCenterDelegate.userNotificationCenter(_:didReceive:withCompletionHandler:))) {
                forward.userNotificationCenter?(center, didReceive: response, withCompletionHandler: completionHandler)
            } else {
                if let approvalId { openReview(approvalId) }
                completionHandler()
            }
            return
        }
        if decision == "reply", text?.isEmpty ?? true {
            completionHandler()
            return
        }

        // The app may be in the background with no UI: keep it alive until the answer is sent.
        var task = UIBackgroundTaskIdentifier.invalid
        task = UIApplication.shared.beginBackgroundTask(withName: "vixi-approval") {
            UIApplication.shared.endBackgroundTask(task)
        }
        Self.resolve(approvalId: approvalId, decision: decision, text: text, actionToken: token) { notice in
            if let notice { Self.postNotice(notice, approvalId: approvalId) }
            completionHandler()
            UIApplication.shared.endBackgroundTask(task)
        }
    }

    // MARK: Answering

    /// POST /api/approvals/<id>/resolve with the notification's single-use token. Calls back with
    /// nil on success, else the sentence to show.
    static func resolve(approvalId: String, decision: String, text: String?, actionToken: String,
                        completion: @escaping (String?) -> Void) {
        guard UUID(uuidString: approvalId) != nil, let origin = apiOrigin(),
              let url = URL(string: "\(origin)/api/approvals/\(approvalId.lowercased())/resolve") else {
            completion("Open Vixi to answer this request.")
            return
        }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body: [String: Any] = ["decision": decision, "actionToken": actionToken]
        if let text { body["text"] = text }
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: request) { data, response, _ in
            guard let status = (response as? HTTPURLResponse)?.statusCode else {
                completion("Could not reach Vixi. Open the app to answer.")
                return
            }
            if (200..<300).contains(status) {
                completion(nil)
                return
            }
            // Errors are `{ error: "<code>", message }`.
            let code = (data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any])?["error"] as? String
            completion(notice(status: status, code: code))
        }.resume()
    }

    static func notice(status: Int, code: String?) -> String {
        switch (status, code) {
        case (409, _): return "This was already answered somewhere else."
        case (410, _): return "This request expired before it was answered."
        case (_, "open_app"), (_, "confirmation_required"): return "Open Vixi to review and approve this request."
        case (401, _): return "This notification can no longer answer. Open Vixi to review the request."
        default: return "Vixi could not take that answer. Open the app to try again."
        }
    }

    private static func postNotice(_ body: String, approvalId: String) {
        let content = UNMutableNotificationContent()
        content.title = "Vixi"
        content.body = body
        content.categoryIdentifier = noticeCategory
        content.threadIdentifier = "vixi-approvals"
        content.userInfo = ["vixi": "approval", "approvalId": approvalId]
        let request = UNNotificationRequest(identifier: "approval-notice-\(approvalId)", content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request)
    }

    private func openReview(_ approvalId: String) {
        guard UUID(uuidString: approvalId) != nil, let url = URL(string: "vixi://approvals/\(approvalId.lowercased())") else { return }
        DispatchQueue.main.async { UIApplication.shared.open(url) }
    }

    // MARK: Closed elsewhere

    /// A background push `vixi: "approval_closed"`: remove that request's notification (and any notice).
    static func withdraw(approvalId: String, completion: @escaping () -> Void) {
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { delivered in
            let ids = delivered
                .filter { ($0.request.content.userInfo["approvalId"] as? String)?.lowercased() == approvalId.lowercased() }
                .map(\.request.identifier)
            center.removeDeliveredNotifications(withIdentifiers: ids + ["approval-\(approvalId)", "approval-notice-\(approvalId)"])
            completion()
        }
    }

    // MARK: Configuration

    /// `plugins.VixiShell.apiOrigin` from capacitor.config.ts (the accounts host for this build).
    static func apiOrigin() -> String? {
        guard
            let url = Bundle.main.url(forResource: "capacitor.config", withExtension: "json"),
            let data = try? Data(contentsOf: url),
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let shell = (json["plugins"] as? [String: Any])?["VixiShell"] as? [String: Any],
            let origin = shell["apiOrigin"] as? String,
            let parsed = URL(string: origin), let host = parsed.host,
            // Plain http only for local development (the mock cloud, the dev stack on *.localhost).
            parsed.scheme == "https" || host == "localhost" || host.hasSuffix(".localhost") || host == "127.0.0.1"
        else { return nil }
        return origin.hasSuffix("/") ? String(origin.dropLast()) : origin
    }
}
