import XCTest
@testable import TavixCore

/// Real install into a scratch home: venv + wheel + driver copy + pairing against the mock API.
/// Run with: TAVIX_IT=1 TAVIX_IT_APP=<path to Tavix.app> TAVIX_IT_API=http://127.0.0.1:4010 TAVIX_IT_TOKEN=<user bearer> swift test --filter Install
final class InstallIntegrationTests: XCTestCase {
    /// Install only (no pairing): bundled uv, hash-pinned offline wheelhouse, then a full uninstall into a scratch home.
    /// TAVIX_IT=1 TAVIX_IT_APP=build/Tavix.app swift test --filter testOfflineInstallAndUninstall
    func testOfflineInstallAndUninstall() async throws {
        let env = ProcessInfo.processInfo.environment
        try XCTSkipUnless(env["TAVIX_IT"] == "1" && env["TAVIX_IT_APP"] != nil, "integration test")
        let app = URL(fileURLWithPath: env["TAVIX_IT_APP"]!)
        let home = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("tavix-off-\(getpid())", isDirectory: true)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: home) }
        let inst = NodeInstaller(paths: TavixPaths(home: home), resources: app.appendingPathComponent("Contents/Resources"))
        XCTAssertNotNil(inst.bundledUV()); XCTAssertNotNil(inst.bundledWheelhouse())
        try await inst.installAll(startService: false)
        XCTAssertTrue(inst.nodeInstalled); XCTAssertTrue(inst.driverInstalled)
        XCTAssertEqual(try Data(contentsOf: inst.paths.uv), try Data(contentsOf: inst.bundledUV()!))   // the pinned binary, not a download
        let v = try await runProcess(inst.paths.nodeBinary, ["--version"])
        XCTAssertTrue(v.output.contains("vixi-node") || v.output.contains("hermes-node"), v.output)   // vixi-node 0.1.1+; hermes-node from an older wheel
        let rep = inst.uninstall(removeData: true, touchSystem: false)
        XCTAssertTrue(rep.failed.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: inst.paths.support.path))
    }

    func testInstallAndPair() async throws {
        let env = ProcessInfo.processInfo.environment
        try XCTSkipUnless(env["TAVIX_IT"] == "1", "integration test; set TAVIX_IT=1")
        let app = URL(fileURLWithPath: env["TAVIX_IT_APP"]!)
        let api = URL(string: env["TAVIX_IT_API"]!)!
        let home = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("tavix-it-\(getpid())", isDirectory: true)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: home) }

        let inst = NodeInstaller(paths: TavixPaths(home: home), resources: app.appendingPathComponent("Contents/Resources"))
        log("installing"); try await inst.installAll(startService: false); log("installed")
        XCTAssertTrue(inst.nodeInstalled)
        XCTAssertTrue(inst.driverInstalled)
        let v = try await runProcess(inst.paths.nodeBinary, ["--version"])
        XCTAssertTrue(v.output.contains("vixi-node") || v.output.contains("hermes-node"), v.output)   // vixi-node 0.1.1+; hermes-node from an older wheel

        let got = expectation(description: "code")
        let box = Box()
        let task = inst.startPairing(api: api, edge: api, name: "IT Mac") { code in box.code = code; got.fulfill() }
        await fulfillment(of: [got], timeout: 20)
        let code = try XCTUnwrap(box.code); log("code \(code)")
        // approve like the web page does
        var req = URLRequest(url: api.appendingPathComponent("v1/nodes/pair/approve"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        req.setValue("Bearer \(env["TAVIX_IT_TOKEN"]!)", forHTTPHeaderField: "authorization")
        req.httpBody = try JSONSerialization.data(withJSONObject: ["code": code])
        let (_, resp) = try await URLSession.shared.data(for: req)
        XCTAssertEqual((resp as? HTTPURLResponse)?.statusCode, 200)
        try await task.value
        XCTAssertTrue(inst.paired)
    }
    /// swift test buffers stdout/stderr, so progress also goes to a file (tail -f it while running).
    func log(_ m: String) {
        let line = Data("\(Date()) IT: \(m)\n".utf8)
        FileHandle.standardError.write(line)
        let path = ProcessInfo.processInfo.environment["TAVIX_IT_LOG"] ?? NSTemporaryDirectory() + "tavix-it.log"
        if let h = FileHandle(forWritingAtPath: path) { h.seekToEndOfFile(); h.write(line); try? h.close() } else { FileManager.default.createFile(atPath: path, contents: line) }
    }
    final class Box: @unchecked Sendable { var code: String? }
}
