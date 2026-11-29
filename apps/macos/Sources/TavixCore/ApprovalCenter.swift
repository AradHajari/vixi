import Foundation

/// Polls the helper for actions waiting for approval (every state-changing computer action) and asks the user.
@MainActor
public final class ApprovalCenter: ObservableObject {
    @Published public private(set) var current: PendingApproval?
    private var polling: Task<Void, Never>?
    private let client: LocalAPIClient
    private var seen = Set<String>()   // id + timestamp: the helper's ids restart at 1 when it restarts
    /// Replaceable in tests: how the user's decision is confirmed (Touch ID by default).
    /// Called once when a new approval appears (the app raises its floating panel and posts a notification).
    public var onNew: (PendingApproval) -> Void = { _ in }
    /// Called when the current approval was answered or went away (elsewhere, or timed out).
    public var onCleared: (PendingApproval) -> Void = { _ in }
    public var authenticate: (String) async -> Bool = { await ApprovalAuth.confirm(reason: $0) }

    public init(client: LocalAPIClient) { self.client = client }

    public func start() {
        guard polling == nil else { return }
        polling = Task { [weak self] in
            while !Task.isCancelled {
                await self?.tick()
                try? await Task.sleep(nanoseconds: 700_000_000)
            }
        }
    }

    public func stop() { polling?.cancel(); polling = nil; if let c = current { current = nil; onCleared(c) } }

    static func key(_ a: PendingApproval) -> String { "\(a.id)-\(a.ts)" }

    /// Polls in a row that failed. A slow or odd answer (noReply after the timeout, badReply) keeps the open panel; only a helper
    /// that is gone (nothing on the socket) or several failures in a row clear it. Clearing on any error re-raised the same
    /// approval on the next tick, with a second notification.
    private var failures = 0
    static let failuresBeforeClearing = 3

    func tick() async {
        let list: [PendingApproval]
        do { list = try await client.pendingApprovals(); failures = 0 }
        catch {
            failures += 1
            if (error as? LocalAPIError) == .notRunning || failures >= Self.failuresBeforeClearing, let c = current { current = nil; onCleared(c) }
            return
        }
        if current == nil, let next = list.first(where: { !seen.contains(Self.key($0)) }) { current = next; onNew(next) }
        else if let c = current, !list.contains(where: { Self.key($0) == Self.key(c) }) { current = nil; onCleared(c) }
    }

    /// Set when an Allow could not be completed (signature refused, helper gone); the panel can show it.
    @Published public private(set) var lastError: String?

    /// The user pressed Allow or Deny in the sheet. With an approval key, Allow is a signature that itself needs Touch ID / password
    /// (one prompt, and the helper verifies it); without one (older helper) the app asks Touch ID first as before.
    /// Cancelling the Touch ID prompt leaves the request open so it can be retried or denied.
    public func decide(allow: Bool, always: Bool = false) async {
        guard let c = current else { return }
        lastError = nil
        var ok = allow
        let signs = client.signer != nil
        if allow && !signs { ok = await authenticate("Allow Vixi AI to: \(c.summary)") }
        do {
            try await client.resolve(c.id, allow: ok, always: ok && always, reason: "Allow Vixi AI to: \(String(c.summary.prefix(200)))")
        } catch ApproverError.cancelled {
            return
        } catch {
            lastError = (error as? LocalizedError)?.errorDescription ?? "\(error)"
            if ok { try? await client.resolve(c.id, allow: false) }   // never leave it hanging as an implicit yes
        }
        seen.insert(Self.key(c))
        current = nil
        onCleared(c)
    }
}
