import XCTest

/// The phone half of the phone-approvals end-to-end run (vixi/mobile/dev/e2e/README.md): signs in to
/// the mock cloud, allows notifications, then answers what `phone_approvals_agent.py` asks:
///   1. Approve from the lock-screen notification's action,
///   2. Reply from the question notification,
///   3. tap the high-risk notification, review it in the app (screenshot) and Deny there,
/// and finally screenshots the app settings (Needs you, quiet hours). Screenshots go to `E2E_OUT`
/// (pass `TEST_RUNNER_E2E_OUT=<dir>` to xcodebuild).
final class PhoneApprovalsUITests: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "dev.tavix.vixi")
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let authSheet = XCUIApplication(bundleIdentifier: "com.apple.SafariViewService")

    override func setUp() {
        continueAfterFailure = false
    }

    func testAnswerApprovalsFromThePhone() throws {
        app.launch()
        signInIfNeeded()
        allowNotificationsIfAsked()
        // The agent page (mock) is up once the bootstrap hands over.
        XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 60))

        // 1. Approve from the notification, without opening the app.
        XCUIDevice.shared.press(.home)
        openNotificationCenter()
        signalReady()
        showActions(notification(containing: "rm -rf build/", timeout: 300))
        tap(springboard.buttons["Approve"], "Approve action")
        shot("1-approved-from-notification")

        // 2. Reply to a question from the notification.
        showActions(notification(containing: "Which branch should I deploy?", timeout: 120))
        tap(springboard.buttons["Reply"], "Reply action")
        dismissKeyboardTip()
        let field = springboard.textFields.firstMatch.exists ? springboard.textFields.firstMatch : springboard.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), "reply field")
        field.typeText("staging")
        shot("2-reply-typed")
        let send = springboard.buttons["Send"]
        if send.waitForExistence(timeout: 3) { send.tap() } else { field.typeText("\n") }

        // 3. A risky command: the notification only offers Review / Deny; open it in the app.
        showActions(notification(containing: "get.example.dev", timeout: 120))
        XCTAssertFalse(springboard.buttons["Approve"].exists, "a risky request offers no Approve on the notification")
        tap(springboard.buttons["Review"], "Review action")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
        let deny = app.buttons["Deny"]
        XCTAssertTrue(deny.waitForExistence(timeout: 60), "review screen")
        XCTAssertTrue(app.staticTexts["Flagged as risky by the safety check"].exists, "risk badge")
        shot("3-review-screen")
        deny.tap()
        XCTAssertTrue(app.staticTexts["Denied. Vixi will not do it."].waitForExistence(timeout: 20), "denied")
        shot("4-denied-in-app")

        // Settings: the "Needs you" row and quiet hours.
        tap(app.buttons["Back"], "Back")
        XCUIDevice.shared.system.open(URL(string: "vixi://settings")!)
        let confirm = springboard.buttons["Open"]
        if confirm.waitForExistence(timeout: 5) { confirm.tap() }
        XCTAssertTrue(app.staticTexts["Quiet hours"].waitForExistence(timeout: 60), "settings: quiet hours")
        shot("5-settings")
        let quiet = app.switches["Quiet hours"]
        if quiet.exists { quiet.tap() } else { app.buttons["Quiet hours"].tap() }
        XCTAssertTrue(app.staticTexts["From"].waitForExistence(timeout: 20), "quiet hours times")
        shot("6-settings-quiet-hours-on")
    }

    // MARK: - steps

    private func signInIfNeeded() {
        let signIn = app.buttons["Sign in"]
        guard signIn.waitForExistence(timeout: 30) else { return }
        signIn.tap()
        // ASWebAuthenticationSession asks before opening the sign-in page.
        let proceed = springboard.buttons["Continue"]
        if proceed.waitForExistence(timeout: 15) { proceed.tap() }
        // The mock's page has the email filled in; Continue signs in.
        let submit = authSheet.buttons["Continue"].exists ? authSheet.buttons["Continue"] : authSheet.webViews.buttons["Continue"]
        if submit.waitForExistence(timeout: 30) {
            submit.tap()
        } else {
            tap(app.webViews.buttons["Continue"], "mock sign-in Continue")
        }
    }

    private func allowNotificationsIfAsked() {
        let turnOn = app.buttons["Turn on notifications"]
        if turnOn.waitForExistence(timeout: 60) {
            turnOn.tap()
            let allow = springboard.buttons["Allow"]
            if allow.waitForExistence(timeout: 15) { allow.tap() }
        }
        let notNow = app.buttons["Not now"]
        if notNow.waitForExistence(timeout: 5) { notNow.tap() }
    }

    /// Banners fade after a few seconds; Notification Center keeps every delivered notification.
    private func openNotificationCenter() {
        let top = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.005))
        top.press(forDuration: 0.1, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.6)))
    }

    /// The harness (phone_approvals_agent.py --ready-file) starts asking once the phone shows its notifications.
    private func signalReady() {
        guard let dir = ProcessInfo.processInfo.environment["E2E_OUT"] else { return }
        try? Data("ready".utf8).write(to: URL(fileURLWithPath: dir).appendingPathComponent("ready"))
    }

    /// Swipe the notification left and tap View: the long look with the category's actions.
    private func showActions(_ note: XCUIElement) {
        note.swipeLeft()
        tap(springboard.buttons["View"], "View")
        dismissKeyboardTip()
    }

    /// A fresh Simulator shows a one-time keyboard tip sheet over the actions.
    private func dismissKeyboardTip() {
        let tip = springboard.buttons["Continue"]
        if tip.waitForExistence(timeout: 2) { tip.tap() }
    }

    private func notification(containing text: String, timeout: TimeInterval) -> XCUIElement {
        let match = springboard.buttons.matching(NSPredicate(format: "identifier == 'ListCell' AND label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(match.waitForExistence(timeout: timeout), "notification: \(text)")
        return match
    }

    private func tap(_ element: XCUIElement, _ what: String) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), what)
        element.tap()
    }

    private func shot(_ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["E2E_OUT"] {
            try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
    }
}
