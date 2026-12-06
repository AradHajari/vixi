import CoreLocation
import UIKit
import UserNotifications

/// Location reminders that live only on this phone. Each one is a local notification with a
/// UNLocationNotificationTrigger: iOS watches the region and shows the notification on arrival or
/// departure, even when Vixi is not running. Only "When In Use" location access is needed, the app
/// never reads the location itself, and nothing about the place or the owner's whereabouts is sent
/// anywhere.
final class LocationReminders: NSObject, CLLocationManagerDelegate {
    static let shared = LocationReminders()

    /// iOS monitors at most 20 regions per app.
    static let limit = 20
    private static let prefix = "vixi.loc."
    private static let infoKey = "vixiReminder"

    struct Request {
        var title: String
        var body: String?
        var place: String?
        var latitude: Double?
        var longitude: Double?
        var radius: Double
        var leave: Bool
    }

    struct Stored: Codable {
        var id: String
        var title: String
        var body: String?
        var place: String
        var latitude: Double
        var longitude: Double
        var radius: Double
        var when: String
        var createdAt: Double

        var json: [String: Any] {
            var out: [String: Any] = [
                "id": id, "title": title, "place": place, "latitude": latitude, "longitude": longitude,
                "radius": radius, "when": when, "createdAt": createdAt
            ]
            if let body { out["body"] = body }
            return out
        }
    }

    enum Failure: Error {
        case notFound(String)
        case permission(String)
        case limit
    }

    private let manager = CLLocationManager()
    private var authorizationWaiters: [CheckedContinuation<CLAuthorizationStatus, Never>] = []

    override init() {
        super.init()
        manager.delegate = self
    }

    // MARK: Adding

    /// Geocode if needed, ask the owner, get permissions, schedule. Nil when the owner says no.
    @MainActor
    func add(_ request: Request, presenter: UIViewController) async throws -> Stored? {
        if try await all().count >= Self.limit { throw Failure.limit }

        let place: String
        let coordinate: CLLocationCoordinate2D
        if let lat = request.latitude, let lon = request.longitude {
            coordinate = CLLocationCoordinate2D(latitude: lat, longitude: lon)
            place = request.place ?? String(format: "%.4f, %.4f", lat, lon)
        } else {
            let query = request.place ?? ""
            let found = try? await CLGeocoder().geocodeAddressString(query)
            guard let mark = found?.first, let location = mark.location else { throw Failure.notFound(query) }
            coordinate = location.coordinate
            place = Self.label(for: mark, query: query)
        }

        let when = request.leave ? "When you leave \(place)" : "When you arrive at \(place)"
        let agreed = await confirm(
            on: presenter,
            title: "Location reminder",
            message: "“\(request.title)”\n\(when).\n\nThis reminder stays on this iPhone.",
            accept: "Remind me"
        )
        guard agreed else { return nil }

        try await requestPermissions(presenter: presenter)

        let stored = Stored(
            id: Self.prefix + UUID().uuidString,
            title: request.title,
            body: request.body,
            place: place,
            latitude: coordinate.latitude,
            longitude: coordinate.longitude,
            radius: request.radius,
            when: request.leave ? "leave" : "arrive",
            createdAt: Date().timeIntervalSince1970 * 1000
        )
        let content = UNMutableNotificationContent()
        content.title = request.title
        content.body = request.body ?? when
        content.sound = .default
        content.userInfo = [Self.infoKey: (try? JSONEncoder().encode(stored)).flatMap { String(data: $0, encoding: .utf8) } ?? ""]
        let region = CLCircularRegion(center: coordinate, radius: request.radius, identifier: stored.id)
        region.notifyOnEntry = !request.leave
        region.notifyOnExit = request.leave
        let trigger = UNLocationNotificationTrigger(region: region, repeats: false)
        try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: stored.id, content: content, trigger: trigger))
        return stored
    }

    /// "Safeway, 123 Main St" style: the place's name when it has one, then the street.
    private static func label(for mark: CLPlacemark, query: String) -> String {
        let street = [mark.subThoroughfare, mark.thoroughfare].compactMap { $0 }.joined(separator: " ")
        let parts = [mark.name, street.isEmpty ? nil : street, mark.locality].compactMap { $0 }
        var seen = Set<String>()
        let unique = parts.filter { seen.insert($0).inserted }
        return unique.isEmpty ? query : unique.prefix(3).joined(separator: ", ")
    }

    // MARK: Listing and removing

    func all() async throws -> [Stored] {
        let pending = await UNUserNotificationCenter.current().pendingNotificationRequests()
        return pending
            .filter { $0.identifier.hasPrefix(Self.prefix) }
            .compactMap { request in
                (request.content.userInfo[Self.infoKey] as? String)
                    .flatMap { $0.data(using: .utf8) }
                    .flatMap { try? JSONDecoder().decode(Stored.self, from: $0) }
            }
            .sorted { $0.createdAt < $1.createdAt }
    }

    func remove(id: String) {
        guard id.hasPrefix(Self.prefix) else { return }
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [id])
    }

    // MARK: Permissions

    @MainActor
    private func requestPermissions(presenter: UIViewController) async throws {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        if settings.authorizationStatus == .notDetermined {
            _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
        }
        let notifications = await center.notificationSettings().authorizationStatus
        if notifications == .denied {
            await offerSettings(on: presenter, message: "Turn on notifications for Vixi in Settings so the reminder can appear.")
            throw Failure.permission("notifications")
        }

        var status = manager.authorizationStatus
        if status == .notDetermined {
            status = await withCheckedContinuation { waiter in
                authorizationWaiters.append(waiter)
                manager.requestWhenInUseAuthorization()
            }
        }
        if status == .denied || status == .restricted {
            await offerSettings(on: presenter, message: "Allow Vixi to use your location in Settings. It is only used on this iPhone to remind you at the right place.")
            throw Failure.permission("location")
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let status = manager.authorizationStatus
        guard status != .notDetermined else { return }
        let waiters = authorizationWaiters
        authorizationWaiters.removeAll()
        waiters.forEach { $0.resume(returning: status) }
    }

    // MARK: Dialogs

    @MainActor
    private func confirm(on presenter: UIViewController, title: String, message: String, accept: String) async -> Bool {
        await withCheckedContinuation { done in
            let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Not now", style: .cancel) { _ in done.resume(returning: false) })
            let yes = UIAlertAction(title: accept, style: .default) { _ in done.resume(returning: true) }
            alert.addAction(yes)
            alert.preferredAction = yes
            presenter.present(alert, animated: true)
        }
    }

    @MainActor
    func offerSettings(on presenter: UIViewController, message: String) async {
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            let alert = UIAlertController(title: "Vixi needs permission", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Not now", style: .cancel) { _ in done.resume() })
            alert.addAction(UIAlertAction(title: "Open Settings", style: .default) { _ in
                if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                done.resume()
            })
            presenter.present(alert, animated: true)
        }
    }

    @MainActor
    static func inform(on presenter: UIViewController, title: String, message: String) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        presenter.present(alert, animated: true)
    }
}
