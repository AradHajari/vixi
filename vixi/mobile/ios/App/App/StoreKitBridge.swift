import StoreKit
import UIKit

/// StoreKit 2 for the Vixi plans (vixi/CONTRACT.md "In-app purchases"). The server decides the
/// plan: each transaction's signed JWS goes to it, and a transaction is finished only after the
/// server has stored it (storeFinish), so an interrupted purchase is handed back on next launch.
@MainActor
final class StoreKitBridge {
    static let shared = StoreKitBridge()

    enum Failure: Error {
        case unknownProduct
        case badToken
        case unverified
    }

    /// Verified, unfinished transactions by id, so storeFinish can finish them.
    private var unfinished: [UInt64: Transaction] = [:]
    private var updates: Task<Void, Never>?

    /// Listen for transactions that arrive outside a purchase call: renewals, Ask to Buy
    /// approvals, purchases made on another device. `onUpdate` tells the page to sync.
    func start(onUpdate: @escaping @MainActor () -> Void) {
        guard updates == nil else { return }
        updates = Task { @MainActor [weak self] in
            for await result in Transaction.updates {
                guard case .verified(let transaction) = result else { continue }
                self?.unfinished[transaction.id] = transaction
                onUpdate()
            }
        }
    }

    func products(ids: [String]) async throws -> [[String: Any]] {
        let products = try await Product.products(for: ids)
        return products.map { ["id": $0.id, "title": $0.displayName, "price": $0.displayPrice] }
    }

    /// The purchase for the server, or nil when it is pending (Ask to Buy, a slow payment).
    /// Throws CancellationError when the owner cancels.
    func purchase(productId: String, accountToken: String) async throws -> [String: Any]? {
        guard let token = UUID(uuidString: accountToken) else { throw Failure.badToken }
        guard let product = try await Product.products(for: [productId]).first else { throw Failure.unknownProduct }
        switch try await product.purchase(options: [.appAccountToken(token)]) {
        case .success(let result):
            return try record(result)
        case .pending:
            return nil
        case .userCancelled:
            throw CancellationError()
        @unknown default:
            return nil
        }
    }

    func pending() async -> [[String: Any]] {
        var out: [[String: Any]] = []
        for await result in Transaction.unfinished {
            if let purchase = try? record(result) { out.append(purchase) }
        }
        return out
    }

    /// Restore purchases: sync with the App Store (it may ask the owner to sign in), then every
    /// current subscription.
    func restore() async throws -> [[String: Any]] {
        try await AppStore.sync()
        var out: [[String: Any]] = []
        for await result in Transaction.currentEntitlements {
            if let purchase = try? record(result) { out.append(purchase) }
        }
        return out
    }

    func finish(id: String) async {
        guard let key = UInt64(id) else { return }
        if let transaction = unfinished.removeValue(forKey: key) {
            await transaction.finish()
            return
        }
        for await result in Transaction.unfinished {
            if case .verified(let transaction) = result, transaction.id == key {
                await transaction.finish()
            }
        }
    }

    func manage(in scene: UIWindowScene?) async {
        guard let scene else { return }
        try? await AppStore.showManageSubscriptions(in: scene)
    }

    /// The server checks the JWS itself; the device only drops what StoreKit could not verify.
    private func record(_ result: VerificationResult<Transaction>) throws -> [String: Any] {
        guard case .verified(let transaction) = result else { throw Failure.unverified }
        unfinished[transaction.id] = transaction
        return ["store": "apple", "id": String(transaction.id), "signedTransaction": result.jwsRepresentation]
    }
}
