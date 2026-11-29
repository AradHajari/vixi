import XCTest
@testable import TavixCore

final class AccessedTodayTests: XCTestCase {
    private func entry(_ ts: Double, _ summary: String, _ outcome: String) -> ActivityEntry {
        ActivityEntry(ts: ts, tool: "click", summary: summary, outcome: outcome)
    }

    func testGroupsTodayByAppAndIgnoresYesterday() {
        let cal = Calendar(identifier: .gregorian)
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let midnight = cal.startOfDay(for: now).timeIntervalSince1970
        let es = [
            entry(midnight - 10, "click bundle_id=com.apple.Notes x=1", "ok"),
            entry(midnight + 10, "click bundle_id=com.apple.Notes x=1", "ok"),
            entry(midnight + 20, "type text bundle_id=com.apple.Notes", "ok"),
            entry(midnight + 30, "click bundle_id=com.apple.Safari", "denied"),
            entry(midnight + 40, "click bundle_id=com.apple.mail", "blocked"),
            entry(midnight + 50, "start session", "ok"),
        ]
        let s = AccessedToday.summarize(es, now: now, calendar: cal)
        XCTAssertEqual(s.done, 3)
        XCTAssertEqual(s.denied, 1)
        XCTAssertEqual(s.blocked, 1)
        XCTAssertEqual(s.other, 1)
        XCTAssertEqual(s.apps.map(\.bundleID), ["com.apple.mail", "com.apple.Safari", "com.apple.Notes"])
        XCTAssertEqual(s.apps.last?.done, 2)
        XCTAssertEqual(s.headline, "Today Vixi did 3 actions in 3 apps. You refused 1. 1 was blocked.")
    }

    func testEmptyAndParsing() {
        XCTAssertTrue(AccessedToday.summarize([]).isEmpty)
        XCTAssertEqual(AccessedToday.summarize([]).headline, "Vixi hasn't used this Mac today.")
        XCTAssertEqual(AccessedToday.bundleID(in: "click name=Save app=com.x.y"), "com.x.y")
        XCTAssertNil(AccessedToday.bundleID(in: "emergency stop"))
    }
}
