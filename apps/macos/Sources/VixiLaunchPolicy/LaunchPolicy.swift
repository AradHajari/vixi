import Foundation
import Security
import CryptoKit

/// What VixiHelper (the LaunchAgent launcher in "Vixi AI Computer Use.app") agrees to start. The launcher lends this app's
/// Accessibility / Screen Recording / Automation grants to its child, so it starts only the product's own programs
/// (security audits 2026-11-11 and 2026-11-18), each compared after realpath (no symlink or `..` tricks):
///   - anything inside the helper app's own bundle (sealed by the helper's own signature);
///   - the connector inside an installed Vixi AI desktop app: <Applications>/…/<app>.app/Contents/MacOS/vixi-node, where the
///     app's bundle id is dev.tavix.desktop and <Applications> is /Applications or ~/Applications. This is the frozen, signed
///     connector the desktop app ships, and its code signature must be valid AND made by the same signer as the launcher;
///   - the driver the Mac app installs: ~/Library/Application Support/Tavix/node/computer/cua-driver/cua-driver (or its older
///     name). Its signature must be valid and made by the launcher's signer or by the vendor's Developer ID (Cua AI, Inc.);
///   - the connector the native Mac app installs: ~/Library/Application Support/Tavix/venv/bin/vixi-node (or the older
///     hermes-node). It is a Python entry point in a venv, so there is no signature to check.
/// Anything else is refused.
///
/// Limits: the signer check stops a same-user program from swapping the desktop app's connector or the driver for its own code
/// (an ad-hoc or differently signed binary is refused). It does not cover the venv connector (a script, its interpreter and
/// site-packages are user-writable, and it starts the driver itself). Closing that needs the frozen, signed connector everywhere
/// (runtime-pack work). The file is checked before it is started AND the started process is checked again before it runs
/// (`runningSigned`, VixiHelper starts it suspended), so swapping the file between the check and the start does not help;
/// and the launcher drops DYLD_* and PyInstaller's bootloader variables from the child's environment
/// (`childEnvironment`), so a signed but non-hardened connector cannot be made to load other code through them.
public enum LaunchPolicy {
    /// Team id of the vendor's Developer ID that signs the bundled cua-driver (apps/desktop/scripts/cua-driver.env CUA_DRIVER_DARWIN_TEAM).
    public static let driverVendorTeam = "YCK386LBJ7"

    public struct Context {
        public var home: String
        public var ownBundle: String?
        public var applicationRoots: [String]
        /// Code requirement the connector and the driver must satisfy as "signed by us"; nil when the launcher itself is
        /// unsigned or ad-hoc (a local developer build), and then only a valid signature is required.
        public var ownSigner: String?
        public init(home: String, ownBundle: String?, applicationRoots: [String], ownSigner: String?) {
            self.home = home; self.ownBundle = ownBundle; self.applicationRoots = applicationRoots; self.ownSigner = ownSigner
        }

        /// The running launcher: the account's home (not $HOME), its own bundle, its own signer.
        public static func current() -> Context {
            var home = NSHomeDirectory()
            if let pw = getpwuid(getuid()), let dir = pw.pointee.pw_dir { home = String(cString: dir) }
            return Context(home: home, ownBundle: Bundle.main.bundlePath, applicationRoots: ["/Applications", home + "/Applications"],
                           ownSigner: LaunchPolicy.ownSignerRequirement())
        }
    }

    /// What must hold for an allowed program once it is started.
    public enum Rule: Equatable {
        case none                         // inside this app's own bundle, or the venv script: path check only
        case signed(String?)              // a valid code signature that satisfies this requirement (any valid one when nil)
    }

    public enum Decision: Equatable {
        case allowed(String, Rule)    // resolved path to start, and what the started process must satisfy
        case notAllowed               // not one of the product's programs
        case badSignature(String)     // one of the product's paths, but not code signed by the product (or its vendor)
    }

    static func real(_ p: String) -> String? {
        guard let r = realpath(p, nil) else { return nil }
        defer { free(r) }
        return String(cString: r)
    }

    public static func decide(_ program: String, _ ctx: Context) -> Decision {
        guard let path = real(program) else { return .notAllowed }

        if let bundle = ctx.ownBundle, bundle.hasSuffix(".app"), let own = real(bundle), path.hasPrefix(own + "/") { return .allowed(path, .none) }

        let support = ctx.home + "/Library/Application Support/Tavix"
        let venv = [support + "/venv/bin/vixi-node", support + "/venv/bin/hermes-node"]
        if venv.contains(where: { real($0) == path }) { return .allowed(path, .none) }

        let driver = [support + "/node/computer/cua-driver/cua-driver", support + "/node/computer/cua-driver/Vixi AI Computer Use"]
        if driver.contains(where: { real($0) == path }) {
            let vendor = "anchor apple generic and certificate leaf[subject.OU] = \"\(driverVendorTeam)\""
            let req = ctx.ownSigner.map { "(\($0)) or (\(vendor))" } ?? nil
            return signed(path, requirement: req) ? .allowed(path, .signed(req)) : .badSignature(path)
        }

        let tail = "/Contents/MacOS/vixi-node"
        if path.hasSuffix(".app" + tail) {
            let app = String(path.dropLast(tail.count))
            for root in ctx.applicationRoots {
                if let r = real(root), path.hasPrefix(r + "/"), Bundle(path: app)?.bundleIdentifier == "dev.tavix.desktop" {
                    return signed(path, requirement: ctx.ownSigner) ? .allowed(path, .signed(ctx.ownSigner)) : .badSignature(path)
                }
            }
        }
        return .notAllowed
    }

    /// True when `path` carries a valid code signature (strict, every architecture) that satisfies `requirement`
    /// (any valid signature when nil). An unsigned file is never accepted.
    public static func signed(_ path: String, requirement: String?) -> Bool {
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &code) == errSecSuccess, let code else { return false }
        var req: SecRequirement?
        if let requirement {
            guard SecRequirementCreateWithString(requirement as CFString, [], &req) == errSecSuccess else { return false }
        }
        let flags = SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures)
        return SecStaticCodeCheckValidity(code, flags, req) == errSecSuccess
    }

    /// True when the process `pid` (the launcher's own child, started suspended so it has run nothing yet) is the code the
    /// kernel validated at exec, still matches the file on disk, and satisfies `requirement` (any valid signature when nil).
    /// Closes the gap between `decide` reading the file and the spawn exec'ing it: a file swapped in between is unsigned or
    /// differently signed in the running process, and one swapped after the exec no longer matches the disk.
    public static func runningSigned(pid: pid_t, requirement: String?) -> Bool {
        var code: SecCode?
        let attrs = [kSecGuestAttributePid as String: NSNumber(value: pid)] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attrs, [], &code) == errSecSuccess, let code else { return false }
        var req: SecRequirement?
        if let requirement {
            guard SecRequirementCreateWithString(requirement as CFString, [], &req) == errSecSuccess else { return false }
        }
        return SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), req) == errSecSuccess
    }

    /// The environment the launcher passes to its child: everything but the variables that make a signed program load other
    /// code (dyld's DYLD_*, and the PyInstaller bootloader's own hand-off variables), which a LaunchAgent plist could set.
    public static func childEnvironment(_ env: [String]) -> [String] {
        env.filter { e in !["DYLD_", "_PYI_", "_MEIPASS"].contains(where: { e.hasPrefix($0) }) }
    }

    /// "Signed by the same identity as this process": the Developer ID team when there is one, otherwise the exact leaf
    /// certificate (a local signing identity such as "Hermes Local Signing"). nil when this process is unsigned or ad-hoc.
    public static func ownSignerRequirement() -> String? {
        var me: SecCode?
        var staticMe: SecStaticCode?
        guard SecCodeCopySelf([], &me) == errSecSuccess, let me,
              SecCodeCopyStaticCode(me, [], &staticMe) == errSecSuccess, let staticMe else { return nil }
        return signerRequirement(of: staticMe)
    }

    /// The signer requirement (see `ownSignerRequirement`) of the code at `path`; used by tests.
    public static func signerRequirement(ofPath path: String) -> String? {
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &code) == errSecSuccess, let code else { return nil }
        return signerRequirement(of: code)
    }

    static func signerRequirement(of code: SecStaticCode) -> String? {
        var info: CFDictionary?
        guard SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
              let dict = info as? [String: Any],
              let certs = dict[kSecCodeInfoCertificates as String] as? [SecCertificate], let leaf = certs.first else { return nil }
        if let team = dict[kSecCodeInfoTeamIdentifier as String] as? String, !team.isEmpty,
           team.range(of: #"^[A-Z0-9]{10}$"#, options: .regularExpression) != nil {
            return "anchor apple generic and certificate leaf[subject.OU] = \"\(team)\""
        }
        let der = SecCertificateCopyData(leaf) as Data
        return "certificate leaf = H\"\(sha1Hex(der))\""
    }

    static func sha1Hex(_ d: Data) -> String {
        // The requirement language names a leaf certificate by its SHA-1; the input is a public certificate.
        Insecure.SHA1.hash(data: d).map { String(format: "%02x", $0) }.joined()
    }
}

/// What the launcher does when it refuses to start a program. It used to exit 77, and the LaunchAgent's KeepAlive
/// (SuccessfulExit = false) then started it again every ThrottleInterval (10 s) forever, while the app said all was well.
/// Now it writes the reason into the helper's home and exits 0, which launchd leaves alone; the app reads the file and shows
/// the error (TavixPaths.launcherRefusal names the same file). A start that goes ahead removes the file.
public enum LaunchRefusal {
    public static let fileName = "launcher-refused.txt"
    /// Exit status after a refusal: 0 when the reason was recorded for the app (the LaunchAgent run, `--home <dir>`), so
    /// KeepAlive SuccessfulExit = false does not restart it. Otherwise (a script or another program started VixiHelper
    /// directly, or the file could not be written) 77 as before: the caller must still see that nothing ran.
    public static func exitCode(recorded: Bool) -> Int32 { recorded ? 0 : 77 }

    /// The helper's home from the LaunchAgent's arguments (`<program> --home <dir> run`), where the file goes.
    public static func statusFile(arguments: [String]) -> URL? {
        guard let i = arguments.firstIndex(of: "--home"), i + 1 < arguments.count, arguments[i + 1].hasPrefix("/") else { return nil }
        return URL(fileURLWithPath: arguments[i + 1], isDirectory: true).appendingPathComponent(fileName)
    }

    /// Writes the reason; true when it is now in the helper's home for the app to show.
    @discardableResult
    public static func record(_ message: String, arguments: [String]) -> Bool {
        guard let f = statusFile(arguments: arguments) else { return false }
        return (try? Data((message + "\n").utf8).write(to: f, options: .atomic)) != nil
    }

    public static func clear(arguments: [String]) {
        guard let f = statusFile(arguments: arguments) else { return }
        try? FileManager.default.removeItem(at: f)
    }
}
