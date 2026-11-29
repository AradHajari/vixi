import XCTest
@testable import TavixCore

final class ShellTests: XCTestCase {
    func testLineHandlerSeesOutputBeforeExit() async throws {
        let box = Lines()
        let r = try await runProcess(URL(fileURLWithPath: "/bin/sh"), ["-c", "echo 'a → code ABCD-2345'; sleep 1; echo done"], timeout: 20) { box.add($0) }
        XCTAssertEqual(r.status, 0)
        XCTAssertEqual(box.all.first, "a → code ABCD-2345")
        XCTAssertEqual(box.all.last, "done")
    }
    final class Lines: @unchecked Sendable {
        private let l = NSLock(); private(set) var all: [String] = []
        func add(_ s: String) { l.lock(); all.append(s); l.unlock() }
    }
}
