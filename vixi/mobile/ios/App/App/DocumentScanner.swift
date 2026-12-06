import UIKit
import VisionKit

/// VisionKit's document camera: finds page edges, flattens and cleans up each page. The pages
/// come back as one PDF for the chat composer.
final class DocumentScanner: NSObject, VNDocumentCameraViewControllerDelegate {
    enum Outcome {
        case scanned(name: String, pdf: Data)
        case cancelled
        case failed(String)
    }

    static let maxBytes = 15 * 1024 * 1024
    private static let maxSide: CGFloat = 2200

    private var completion: ((Outcome) -> Void)?

    static var isSupported: Bool { VNDocumentCameraViewController.isSupported }

    var isScanning: Bool { completion != nil }

    func present(from presenter: UIViewController, completion: @escaping (Outcome) -> Void) {
        self.completion = completion
        let camera = VNDocumentCameraViewController()
        camera.delegate = self
        presenter.present(camera, animated: true)
    }

    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
        let pages = (0..<scan.pageCount).map { scan.imageOfPage(at: $0) }
        controller.dismiss(animated: true)
        DispatchQueue.global(qos: .userInitiated).async {
            let pdf = Self.pdf(from: pages)
            DispatchQueue.main.async {
                if pdf.count > Self.maxBytes {
                    self.finish(.failed("This scan is too large to attach. Try fewer pages."))
                } else {
                    self.finish(.scanned(name: Self.fileName(), pdf: pdf))
                }
            }
        }
    }

    func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
        controller.dismiss(animated: true)
        finish(.cancelled)
    }

    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) {
        controller.dismiss(animated: true)
        finish(.failed(error.localizedDescription))
    }

    private func finish(_ outcome: Outcome) {
        let done = completion
        completion = nil
        done?(outcome)
    }

    /// One page per image, each JPEG-compressed so a several-page scan stays small.
    static func pdf(from pages: [UIImage]) -> Data {
        let renderer = UIGraphicsPDFRenderer(bounds: .zero)
        return renderer.pdfData { context in
            for page in pages {
                let scale = min(1, maxSide / max(page.size.width, page.size.height))
                let size = CGSize(width: (page.size.width * scale).rounded(), height: (page.size.height * scale).rounded())
                let resized = UIGraphicsImageRenderer(size: size).image { _ in page.draw(in: CGRect(origin: .zero, size: size)) }
                let image = resized.jpegData(compressionQuality: 0.72).flatMap(UIImage.init(data:)) ?? resized
                context.beginPage(withBounds: CGRect(origin: .zero, size: size), pageInfo: [:])
                image.draw(in: CGRect(origin: .zero, size: size))
            }
        }
    }

    static func fileName(date: Date = Date()) -> String {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "yyyy-MM-dd HH.mm"
        return "Scan \(format.string(from: date)).pdf"
    }
}
