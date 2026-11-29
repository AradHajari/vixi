import AppKit
import Foundation
import ApplicationServices
import CoreGraphics
import ScreenCaptureKit
import Vision
import VixiLaunchPolicy

// "Vixi AI Computer Use.app" (inside Vixi AI.app). Two jobs:
//
//   VixiHelper <program> [arguments...]   the LaunchAgent's launcher. Starts the real helper (hermes-node) as its CHILD
//        and waits, instead of exec'ing it: macOS attributes Accessibility and Screen Recording to the app that is
//        responsible for a process, and a child keeps its parent's responsibility, so the helper and the driver it
//        starts are "Vixi AI Computer Use" in the permission prompts and in System Settings.
//   VixiHelper --ocr <image file>       read the text in a picture with the system's Vision framework (one line per text line on
//        stdout), for what the accessibility tree does not carry (a Calculator display). Needs no permission.
//   VixiHelper --request-access           ask macOS for those two permissions (shows its prompts, adds the entries
//        to the Privacy lists), then exit. It runs from here because the entry is named after the app that asks.
//   VixiHelper --request-access safari    ask for Automation → Safari (the entry appears under "Vixi AI Computer Use" only
//        after this app asked once); prints granted | denied | unknown.
let args = Array(CommandLine.arguments.dropFirst())

if args.first == "--ocr" {
    guard args.count == 2, let img = NSImage(contentsOfFile: args[1]),
          let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        FileHandle.standardError.write(Data("usage: VixiHelper --ocr <image file>\n".utf8))
        exit(64)
    }
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.usesLanguageCorrection = false      // digits and symbols stay as they are
    do { try VNImageRequestHandler(cgImage: cg, options: [:]).perform([req]) } catch { exit(70) }
    // top to bottom, then left to right, as a person reads the picture
    let lines = (req.results ?? []).compactMap { o -> (CGRect, String)? in o.topCandidates(1).first.map { (o.boundingBox, $0.string) } }
        .sorted { $0.0.midY != $1.0.midY ? $0.0.midY > $1.0.midY : $0.0.minX < $1.0.minX }
    print(lines.map { $0.1 }.joined(separator: "\n"))
    exit(0)
}

if args.first == "--request-access", args.count == 2, args[1] == "safari" {
    // Automation → Safari. macOS lists "Vixi AI Computer Use → Safari" in Privacy & Security → Automation only after this app
    // has asked once, so ask here (shows macOS's "wants access to control Safari" prompt the first time). Must be started
    // through LaunchServices (`open -a`), not as a child of a shell or of the app: a child is attributed to its parent and
    // macOS refuses silently. Prints granted | denied | unknown <code> and exits 0 / 1 / 2.
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let safariID = "com.apple.Safari"
    func ask() {
        var target = AEAddressDesc()
        let id = Array(safariID.utf8)
        AECreateDesc(DescType(typeApplicationBundleID), id, id.count, &target)
        let rc = AEDeterminePermissionToAutomateTarget(&target, AEEventClass(typeWildCard), AEEventID(typeWildCard), true)
        AEDisposeDesc(&target)
        switch rc {
        case noErr: print("granted"); exit(0)
        case OSStatus(errAEEventNotPermitted): print("denied"); exit(1)
        default: print("unknown \(rc)"); exit(2)
        }
    }
    DispatchQueue.main.async {
        // The permission can only be asked of a running Safari: start it in the background if needed (never in front).
        if NSRunningApplication.runningApplications(withBundleIdentifier: safariID).isEmpty,
           let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: safariID) {
            let cfg = NSWorkspace.OpenConfiguration()
            cfg.activates = false
            cfg.hides = true
            NSWorkspace.shared.openApplication(at: url, configuration: cfg) { _, _ in
                DispatchQueue.global().asyncAfter(deadline: .now() + 1.5) { ask() }
            }
        } else {
            DispatchQueue.global().async { ask() }
        }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 120) { print("unknown timeout"); exit(2) }   // prompt left unanswered
    app.run()
}

if args.first == "--request-access" {
    // Registers this identity with macOS ("Vixi AI Computer Use" appears in the Privacy lists) and shows macOS's own prompts for the
    // two permissions, then exits. It never opens System Settings: the app does that, one page at a time, from what the
    // computer-control service reports (AppModel / PaneSequencer), so there is exactly one thing deciding which page is next.
    // Run as a background app (macOS delivers these requests only to a process with an event loop).
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    DispatchQueue.main.async {
        _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
        if !CGPreflightScreenCaptureAccess() {
            _ = CGRequestScreenCaptureAccess()
            // macOS lists an app under Screen Recording only after it has really tried to capture, and on current macOS only
            // ScreenCaptureKit counts (the old CGDisplayCreateImage path is deprecated and registers nothing). Ask for the
            // shareable windows and discard the answer; the call is what puts "Vixi AI Computer Use" in the list.
            Task { _ = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true) }
        }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 4) { exit(0) }
    app.run()
}

guard let program = args.first else {
    FileHandle.standardError.write(Data("usage: VixiHelper <program> [arguments...] | --request-access\n".utf8))
    exit(64)
}

// Starts only the product's own programs; the desktop app's connector and the driver must also be code signed by the product
// (or, for the driver, its vendor). The rules and their limits: Sources/VixiLaunchPolicy/LaunchPolicy.swift.
let resolved: String
let rule: LaunchPolicy.Rule
/// A refusal is final until something changes (a reinstall, an update): say why in the log and in the helper's home, where the
/// app shows it, and exit 0 so launchd does not start the same refused program again every 10 s (LaunchRefusal). Without a
/// helper home to write to (VixiHelper started directly by a script) it exits 77 as before.
func refuse(_ message: String) -> Never {
    FileHandle.standardError.write(Data("VixiHelper: \(message)\n".utf8))
    exit(LaunchRefusal.exitCode(recorded: LaunchRefusal.record(message, arguments: args)))
}
switch LaunchPolicy.decide(program, .current()) {
case .allowed(let p, let r): resolved = p; rule = r
case .badSignature(let p):
    refuse("refusing to start \(p): its code signature is missing, broken or not Vixi AI's")
case .notAllowed:
    refuse("refusing to start \(program): it is not Vixi AI's connector or driver (only programs inside this app, the installed vixi-node and cua-driver may be started)")
}

// Every cua-driver under this launcher (started by vixi-node, or directly) runs embedded: it then keeps this app as the process
// macOS holds responsible. Without it the driver re-execs itself with responsibility disclaimed and becomes its own identity,
// a separate "cua-driver" entry in Privacy & Security that asks for Accessibility / Screen Recording a second time.
setenv("CUA_DRIVER_EMBEDDED", "1", 1)
setenv("CUA_DRIVER_HOST_BUNDLE_ID", Bundle.main.bundleIdentifier ?? "dev.tavix.mac.computeruse", 1)

// launchctl stop / bootout / logout: pass the signal on, then exit with the child. Set up before the start, so a signal that
// arrives while the suspended child is being checked is kept and passed on once the main queue runs (the handlers run only
// from dispatchMain, after the spawn); the child gets these signals' default actions back (POSIX_SPAWN_SETSIGDEF).
var child: pid_t = 0
let forwarded = [SIGTERM, SIGINT, SIGHUP]
var sources: [DispatchSourceSignal] = []
for sig in forwarded {
    signal(sig, SIG_IGN)
    let s = DispatchSource.makeSignalSource(signal: sig, queue: .main)
    s.setEventHandler { if child > 0 { kill(child, sig) } }
    s.resume()
    sources.append(s)
}

// Started suspended, so its signature is checked again on the process the kernel actually exec'd before it runs a single
// instruction (a file swapped after `decide` read it is caught here), and without the variables that would make it load
// other code (LaunchPolicy.childEnvironment).
let argv: [UnsafeMutablePointer<CChar>?] = args.map { strdup($0) } + [nil]
var envStrings: [String] = []
var ep = environ
while let e = ep.pointee { envStrings.append(String(cString: e)); ep += 1 }
let envp: [UnsafeMutablePointer<CChar>?] = LaunchPolicy.childEnvironment(envStrings).map { strdup($0) } + [nil]
var attr: posix_spawnattr_t?
posix_spawnattr_init(&attr)
var defaults = sigset_t()
sigemptyset(&defaults)
for sig in forwarded { sigaddset(&defaults, sig) }
posix_spawnattr_setsigdefault(&attr, &defaults)
posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_START_SUSPENDED | POSIX_SPAWN_SETSIGDEF))
let rc = posix_spawn(&child, resolved, nil, &attr, argv, envp)
posix_spawnattr_destroy(&attr)
guard rc == 0 else {
    FileHandle.standardError.write(Data("VixiHelper: could not start \(program): \(String(cString: strerror(rc)))\n".utf8))
    exit(71)
}
if case .signed(let requirement) = rule, !LaunchPolicy.runningSigned(pid: child, requirement: requirement) {
    kill(child, SIGKILL)
    var st: Int32 = 0
    while waitpid(child, &st, 0) < 0 && errno == EINTR {}
    refuse("refusing to run \(resolved): the started program's code signature is missing, broken or not Vixi AI's")
}
LaunchRefusal.clear(arguments: args)
kill(child, SIGCONT)

DispatchQueue.global().async {
    var status: Int32 = 0
    while waitpid(child, &status, 0) < 0 && errno == EINTR {}
    // WIFEXITED / WEXITSTATUS / WTERMSIG as plain arithmetic (the macros are not importable)
    let code: Int32 = (status & 0x7f) == 0 ? (status >> 8) & 0xff : 128 + (status & 0x7f)
    exit(code)
}
dispatchMain()
