import Foundation

/// Content shared to Vixi from the share extension, handed to the app through the App Group
/// container. Compiled into both the app and the extension.
///
/// The extension writes one folder per share: the files first, `item.json` last, so the app only
/// ever reads complete shares. The app takes the newest share when it becomes active and deletes
/// every folder, so nothing shared lingers on disk.
enum ShareInbox {
    static let appGroup = "group.dev.tavix.vixi"
    static let maxFiles = 10
    static let maxBytes = 15 * 1024 * 1024
    static let maxText = 20_000
    /// Shares older than this are dropped instead of opened (the app was not opened in time).
    static let maxAge: TimeInterval = 60 * 60
    /// Posted in the app when the extension's vixi://share?inbox= link arrives.
    static let arrived = Notification.Name("VixiShareInboxArrived")

    struct Item: Codable {
        var text: String?
        var url: String?
        var title: String?
        var files: [File]
        var createdAt: Date
    }

    struct File: Codable {
        var name: String
        var mimeType: String
        /// File name inside the share's folder.
        var path: String
    }

    static var root: URL? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
            .appendingPathComponent("ShareInbox", isDirectory: true)
    }

    /// A new, empty folder for one share.
    static func makeFolder(id: String) throws -> URL {
        guard let root else { throw CocoaError(.fileNoSuchFile) }
        let folder = root.appendingPathComponent(id, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    /// Seal a share: written last and atomically, so a reader never sees half a share.
    static func commit(_ item: Item, in folder: URL) throws {
        let data = try JSONEncoder().encode(item)
        try data.write(to: folder.appendingPathComponent("item.json"), options: .atomic)
    }

    /// The newest complete, recent share with its files' bytes; empties the inbox.
    static func drain() -> (item: Item, files: [(File, Data)])? {
        guard let root, let folders = try? FileManager.default.contentsOfDirectory(
            at: root, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]
        ) else { return nil }
        var newest: (item: Item, folder: URL)?
        for folder in folders {
            guard let data = try? Data(contentsOf: folder.appendingPathComponent("item.json")),
                  let item = try? JSONDecoder().decode(Item.self, from: data) else {
                // Not sealed: still being written, or abandoned. Abandoned ones go after an hour.
                if let created = (try? folder.resourceValues(forKeys: [.creationDateKey]))?.creationDate,
                   Date().timeIntervalSince(created) > maxAge {
                    try? FileManager.default.removeItem(at: folder)
                }
                continue
            }
            if Date().timeIntervalSince(item.createdAt) <= maxAge, item.createdAt > (newest?.item.createdAt ?? .distantPast) {
                newest = (item, folder)
            }
        }
        var files: [(File, Data)] = []
        if let newest {
            for file in newest.item.files {
                // `path` is a bare name written by the extension; never follow anything else.
                guard !file.path.contains("/"), !file.path.hasPrefix("."),
                      let data = try? Data(contentsOf: newest.folder.appendingPathComponent(file.path)) else { continue }
                files.append((file, data))
            }
        }
        for folder in folders where (try? Data(contentsOf: folder.appendingPathComponent("item.json"))) != nil {
            try? FileManager.default.removeItem(at: folder)
        }
        return newest.map { ($0.item, files) }
    }
}
