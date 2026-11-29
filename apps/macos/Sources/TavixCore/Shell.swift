import Foundation

public struct ShellResult: Sendable { public let status: Int32; public let output: String }

/// Runs a helper process and collects output. Used for uv, hermes-node and codesign checks; never with user text.
public func runProcess(_ exe: URL, _ args: [String], env: [String: String] = [:], timeout: TimeInterval = 600,
                       lineHandler: (@Sendable (String) -> Void)? = nil) async throws -> ShellResult {
    // Cancelling the calling task ends the process (the Cancel button while pairing); the caller sees its exit status and checks
    // `Task.isCancelled` itself.
    let box = ProcessBox()
    return try await withTaskCancellationHandler(operation: {
      try await withCheckedThrowingContinuation { (cont: CheckedContinuation<ShellResult, Error>) in
        DispatchQueue.global().async {
            let p = Process()
            p.executableURL = exe
            p.arguments = args
            var e = ProcessInfo.processInfo.environment
            for (k, v) in env { e[k] = v }
            p.environment = e
            let pipe = Pipe()
            p.standardOutput = pipe
            p.standardError = pipe
            p.standardInput = FileHandle.nullDevice
            var all = Data()
            var pending = Data()
            let lock = NSLock()

            func emitCompleteLines(_ chunk: Data, flush: Bool = false) {
                lock.lock()
                all.append(chunk)
                pending.append(chunk)
                var ready: [String] = []
                while let nl = pending.firstIndex(of: 0x0a) {
                    let lineData = pending.prefix(upTo: nl)
                    pending.removeSubrange(...nl)
                    if !lineData.isEmpty {
                        ready.append(String(decoding: lineData, as: UTF8.self))
                    }
                }
                if flush, !pending.isEmpty {
                    ready.append(String(decoding: pending, as: UTF8.self))
                    pending.removeAll()
                }
                lock.unlock()
                if let handler = lineHandler {
                    for line in ready { handler(line) }
                }
            }

            pipe.fileHandleForReading.readabilityHandler = { h in
                let d = h.availableData
                guard !d.isEmpty else { return }
                emitCompleteLines(d)
            }
            do { try p.run() } catch { cont.resume(throwing: error); return }
            box.started(p)
            let timer = DispatchWorkItem { if p.isRunning { p.terminate() } }
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: timer)
            p.waitUntilExit()
            timer.cancel()
            pipe.fileHandleForReading.readabilityHandler = nil
            // Drain whatever the handler had not delivered yet (the last line, e.g. a pairing code printed just before exit).
            let rest = (try? pipe.fileHandleForReading.readToEnd()) ?? Data()
            emitCompleteLines(rest, flush: true)
            lock.lock(); let out = String(decoding: all, as: UTF8.self); lock.unlock()
            cont.resume(returning: ShellResult(status: p.terminationStatus, output: out))
        }
      }
    }, onCancel: { box.cancel() })
}

/// Holds the running process so a cancelled task can end it (also when the cancel arrives before the process started).
private final class ProcessBox: @unchecked Sendable {
    private let lock = NSLock()
    private var process: Process?
    private var cancelled = false
    func started(_ p: Process) {
        lock.lock(); defer { lock.unlock() }
        process = p
        if cancelled, p.isRunning { p.terminate() }
    }
    func cancel() {
        lock.lock(); defer { lock.unlock() }
        cancelled = true
        if let p = process, p.isRunning { p.terminate() }
    }
}
