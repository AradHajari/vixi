import Foundation

/// Pure logic for Handoff (phone -> Mac) and Continuity Camera (iPhone photo/scan -> Mac chat).
public enum Continuity {
    /// Custom Handoff activity type published by the iPhone app (and accepted here). It always carries a `webpageURL`
    /// so a device without Vixi AI falls back to the browser.
    public static let chatActivityType = "dev.tavix.app.chat"
    public static let browsingWeb = "NSUserActivityTypeBrowsingWeb"

    /// The page the Mac should load for an incoming activity, or nil. Only Vixi AI's own https pages under `/app` are
    /// accepted, and `send`/`q` are dropped: a Handoff must never send a message on the user's behalf.
    public static func handoffTarget(env: TavixEnvironment, activityType: String, webpageURL: URL?, userInfo: [AnyHashable: Any]? = nil) -> URL? {
        guard activityType == chatActivityType || activityType == browsingWeb else { return nil }
        var candidate = webpageURL
        if candidate == nil, let sid = userInfo?["sessionId"] as? String, !sid.isEmpty, sid.count <= 128 {
            var c = URLComponents(url: env.appURL, resolvingAgainstBaseURL: false)!
            c.queryItems = [URLQueryItem(name: "s", value: sid)]
            candidate = c.url
        }
        guard let u = candidate, u.scheme == "https", env.isTrusted(u), u.host?.lowercased() == env.appURL.host?.lowercased(),
              u.path == "/app" || u.path.hasPrefix("/app/"),
              var c = URLComponents(url: u, resolvingAgainstBaseURL: false) else { return nil }
        c.queryItems = c.queryItems?.filter { !["send", "q", "code", "token", "nonce"].contains($0.name) }
        if c.queryItems?.isEmpty == true { c.queryItems = nil }
        c.fragment = nil
        return c.url
    }

    // MARK: Continuity Camera

    public enum ImageKind: String, Sendable { case png, jpeg, pdf
        public var mime: String { self == .png ? "image/png" : self == .jpeg ? "image/jpeg" : "application/pdf" }
        public var ext: String { self == .jpeg ? "jpg" : rawValue }
    }

    /// Largest file handed to the web composer (the web uploader has its own cap; this keeps the JS payload sane).
    public static let maxBytes = 20 * 1024 * 1024

    /// Pasteboard types the Mac accepts from "Import from iPhone" (Take Photo: JPEG/PNG/TIFF, Scan Documents: PDF).
    public static let acceptedPasteboardTypes = ["public.png", "public.jpeg", "public.tiff", "com.adobe.pdf"]

    /// File kind by magic bytes (never trust the pasteboard type alone). TIFF is not listed: callers convert it to PNG.
    public static func sniff(_ d: Data) -> ImageKind? {
        let b = [UInt8](d.prefix(8))
        if b.count >= 8, b[0] == 0x89, b[1] == 0x50, b[2] == 0x4E, b[3] == 0x47 { return .png }
        if b.count >= 3, b[0] == 0xFF, b[1] == 0xD8, b[2] == 0xFF { return .jpeg }
        if b.count >= 4, b[0] == 0x25, b[1] == 0x50, b[2] == 0x44, b[3] == 0x46 { return .pdf }
        return nil
    }

    public static func isTIFF(_ d: Data) -> Bool {
        let b = [UInt8](d.prefix(4))
        return b == [0x49, 0x49, 0x2A, 0x00] || b == [0x4D, 0x4D, 0x00, 0x2A]
    }

    /// `iPhone photo 2026-10-19 14.03.07.jpg` (no slashes or colons; stable and sortable).
    public static func fileName(kind: ImageKind, at date: Date = Date(), calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        let stamp = String(format: "%04d-%02d-%02d %02d.%02d.%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0, c.hour ?? 0, c.minute ?? 0, c.second ?? 0)
        return "\(kind == .pdf ? "iPhone scan" : "iPhone photo") \(stamp).\(kind.ext)"
    }

    /// JavaScript that feeds a file to the web chat composer's hidden `<input type=file data-testid="composer-file-input">`:
    /// builds a `File`, puts it in a `DataTransfer`, assigns `input.files` and fires a bubbling `change` (what React's
    /// onChange hears, same path as the "Attach files" picker). Evaluates to "ok", "no-input" or "error".
    /// Inputs are escaped by construction: base64 is [A-Za-z0-9+/=] and the name goes through JSON encoding.
    public static func injectionScript(base64: String, fileName: String, mime: String) -> String {
        let safeB64 = base64.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "+" || $0 == "/" || $0 == "=") }
        let name = (try? String(data: JSONEncoder().encode([fileName]), encoding: .utf8)).flatMap { String($0.dropFirst().dropLast()) } ?? "\"photo\""
        let m = mime.filter { $0.isLetter || $0.isNumber || $0 == "/" || $0 == "-" || $0 == "+" || $0 == "." }
        return """
        (() => { try {
          const inputs = [...document.querySelectorAll('input[type=file][data-testid="composer-file-input"]')];
          const input = inputs[0]; if (!input) return 'no-input';
          const bin = atob('\(safeB64)'); const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const dt = new DataTransfer(); dt.items.add(new File([bytes], \(name), { type: '\(m)' }));
          input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
          return 'ok'; } catch (e) { return 'error'; } })()
        """
    }
}
