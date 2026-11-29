import XCTest
@testable import TavixCore

/// The bundled CPython sits in Contents/Resources/python (Helpers may hold only signed code); older builds kept it in Helpers.
final class BundledPythonTests: XCTestCase {
    private func makeApp(_ rels: [String]) throws -> (URL, NodeInstaller) {
        let app = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("tavix-py-\(UUID().uuidString).app", isDirectory: true)
        let fm = FileManager.default
        try fm.createDirectory(at: app.appendingPathComponent("Contents/Resources"), withIntermediateDirectories: true)
        for rel in rels {
            let bin = app.appendingPathComponent("Contents/\(rel)/bin", isDirectory: true)
            try fm.createDirectory(at: bin, withIntermediateDirectories: true)
            let py = bin.appendingPathComponent("python3")
            try Data("#!/bin/sh\n".utf8).write(to: py)
            try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: py.path)
        }
        return (app, NodeInstaller(paths: TavixPaths(home: app.appendingPathComponent("home")), resources: app.appendingPathComponent("Contents/Resources")))
    }

    func testPrefersResourcesPython() throws {
        let (app, inst) = try makeApp(["Resources/python", "Helpers/python"])
        defer { try? FileManager.default.removeItem(at: app) }
        XCTAssertEqual(inst.bundledPython()?.standardizedFileURL.path, app.appendingPathComponent("Contents/Resources/python").standardizedFileURL.path)
    }

    func testFallsBackToHelpersPythonOfOlderBuilds() throws {
        let (app, inst) = try makeApp(["Helpers/python"])
        defer { try? FileManager.default.removeItem(at: app) }
        XCTAssertEqual(inst.bundledPython()?.standardizedFileURL.path, app.appendingPathComponent("Contents/Helpers/python").standardizedFileURL.path)
    }

    func testNoPython() throws {
        let (app, inst) = try makeApp([])
        defer { try? FileManager.default.removeItem(at: app) }
        XCTAssertNil(inst.bundledPython())
    }
}
