import Foundation
import CoreImage
import CoreImage.CIFilterBuiltins

/// The QR code a Mac shows so the Vixi AI phone app can pair it: `tavix://pair?code=ABCD-2345`. The phone reads only the
/// code, shows this Mac's name, and the user taps Connect there (the same approve step as the web page).
public enum PairingQR {
    /// Pairing codes use this alphabet (no 0/1/I/O) and are shown as XXXX-XXXX.
    static let alphabet = Set("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")

    /// `ABCD-2345` for `abcd2345` / `ABCD-2345`; nil for anything that is not a pairing code.
    public static func normalize(_ raw: String) -> String? {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines).uppercased().replacingOccurrences(of: "-", with: "")
        guard t.count == 8, t.allSatisfy({ alphabet.contains($0) }) else { return nil }
        return "\(t.prefix(4))-\(t.suffix(4))"
    }

    /// The text encoded in the QR code, or nil when `code` is not a valid pairing code.
    public static func link(code: String) -> String? {
        normalize(code).map { "tavix://pair?code=\($0)" }
    }

    /// A crisp, black-on-white QR bitmap (nearest-neighbour scaled so it stays sharp), or nil for a bad code.
    public static func image(code: String, scale: Int = 8) -> CGImage? {
        guard let text = link(code: code) else { return nil }
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let out = filter.outputImage else { return nil }
        let scaled = out.transformed(by: CGAffineTransform(scaleX: CGFloat(scale), y: CGFloat(scale)))
        return CIContext(options: [.useSoftwareRenderer: true]).createCGImage(scaled, from: scaled.extent)
    }
}
