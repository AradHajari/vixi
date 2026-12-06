import UIKit
import UniformTypeIdentifiers

/// "Vixi" in the share sheet. Takes text, links, images, PDFs and other files, puts them in the
/// App Group inbox (ShareInbox) and opens Vixi, which starts a new chat with them. Nothing is
/// sent anywhere from here: the owner reviews the message in Vixi before sending it.
final class ShareViewController: UIViewController {
    private let status = UILabel()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private var started = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        let card = UIView()
        card.backgroundColor = .secondarySystemBackground
        card.layer.cornerRadius = 20
        card.translatesAutoresizingMaskIntoConstraints = false
        status.text = "Opening Vixi…"
        status.font = .preferredFont(forTextStyle: .headline)
        status.textAlignment = .center
        status.numberOfLines = 0
        spinner.startAnimating()
        let stack = UIStackView(arrangedSubviews: [spinner, status])
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)
        view.addSubview(card)
        NSLayoutConstraint.activate([
            card.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            card.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            card.widthAnchor.constraint(equalToConstant: 260),
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 24),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -24),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -20)
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
        Task { await run() }
    }

    @MainActor
    private func run() async {
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { item in
            (item.attachments ?? []).map { (provider: $0, title: item.attributedContentText?.string) }
        }
        let id = UUID().uuidString
        do {
            let folder = try ShareInbox.makeFolder(id: id)
            var item = ShareInbox.Item(text: nil, url: nil, title: nil, files: [], createdAt: Date())
            var texts: [String] = []
            var total = 0
            var skipped = false
            for (provider, title) in providers {
                if item.title == nil, let title, !title.isEmpty { item.title = String(title.prefix(500)) }
                // One attachment that fails to load does not lose the others.
                switch try? await Self.load(provider, into: folder, budget: ShareInbox.maxBytes - total) {
                case .text(let text): texts.append(text)
                case .url(let url): if item.url == nil { item.url = url } else { texts.append(url) }
                case .file(let file, let size):
                    if item.files.count < ShareInbox.maxFiles {
                        item.files.append(file)
                        total += size
                    } else {
                        skipped = true
                    }
                case .skipped: skipped = true
                case .none: break
                }
            }
            let text = texts.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !text.isEmpty { item.text = String(text.prefix(ShareInbox.maxText)) }
            if item.title == item.text { item.title = nil }
            guard item.text != nil || item.url != nil || !item.files.isEmpty else {
                try? FileManager.default.removeItem(at: folder)
                return finish(message: skipped ? "That is too large to share with Vixi." : "Vixi cannot open this kind of content.")
            }
            try ShareInbox.commit(item, in: folder)
            let opened = await openApp(URL(string: "vixi://share?inbox=\(id)")!)
            finish(message: opened ? nil : "Saved. Open Vixi to continue.")
        } catch {
            finish(message: "Vixi could not take this. Try again.")
        }
    }

    private func finish(message: String?) {
        guard let message else {
            extensionContext?.completeRequest(returningItems: nil)
            return
        }
        spinner.stopAnimating()
        spinner.isHidden = true
        status.text = message
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: nil)
        }
    }

    /// Share extensions have no API to open their app. The system's UIApplication sits at the end
    /// of the responder chain and still opens URLs for an extension that asks it directly.
    @MainActor
    private func openApp(_ url: URL) async -> Bool {
        let selector = NSSelectorFromString("openURL:options:completionHandler:")
        var responder: UIResponder? = self
        while let current = responder {
            if current.responds(to: selector), current !== self, current is UIApplication {
                typealias Open = @convention(c) (AnyObject, Selector, NSURL, NSDictionary, ((Bool) -> Void)?) -> Void
                let open = unsafeBitCast(current.method(for: selector), to: Open.self)
                return await withCheckedContinuation { done in
                    open(current, selector, url as NSURL, NSDictionary(), { ok in done.resume(returning: ok) })
                }
            }
            responder = current.next
        }
        return false
    }

    // MARK: Loading attachments

    private enum Loaded {
        case text(String)
        case url(String)
        case file(ShareInbox.File, Int)
        case skipped
    }

    private static func load(_ provider: NSItemProvider, into folder: URL, budget: Int) async throws -> Loaded? {
        // A web page shared from Safari carries its URL; a file URL is a file, not a link.
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
           !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            if let url = try await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL,
               let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" {
                return .url(url.absoluteString)
            }
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
           !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            if let text = try await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                return .text(text)
            }
        }
        // Files: images, PDFs and anything else the composer can attach.
        let types = [UTType.image, .pdf, .movie, .audio, .data]
        guard let type = types.first(where: { provider.hasItemConformingToTypeIdentifier($0.identifier) }) else { return nil }
        let suggestedName = provider.suggestedName
        return try await withCheckedThrowingContinuation { done in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { source, error in
                guard let source else {
                    done.resume(throwing: error ?? CocoaError(.fileReadUnknown))
                    return
                }
                do {
                    let size = (try source.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                    if size > budget {
                        done.resume(returning: .skipped)
                        return
                    }
                    let ext = source.pathExtension
                    let fileType = UTType(filenameExtension: ext) ?? type
                    let name = suggestedName.map { $0.hasSuffix(".\(ext)") || ext.isEmpty ? $0 : "\($0).\(ext)" }
                        ?? source.lastPathComponent
                    let stored = "\(UUID().uuidString)\(ext.isEmpty ? "" : ".\(ext)")"
                    try FileManager.default.copyItem(at: source, to: folder.appendingPathComponent(stored))
                    let mime = fileType.preferredMIMEType ?? "application/octet-stream"
                    done.resume(returning: .file(ShareInbox.File(name: name, mimeType: mime, path: stored), size))
                } catch {
                    done.resume(throwing: error)
                }
            }
        }
    }
}
