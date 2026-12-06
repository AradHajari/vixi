import SwiftUI
import UIKit

/// The colour drawn behind the system bars. Starts as the launch colour (the token `paper`,
/// light or dark) and follows the page through VixiShell.setChrome.
final class ShellChrome: ObservableObject {
    static let shared = ShellChrome()

    @Published var background: UIColor = UIColor(named: "ShellBackground") ?? .systemBackground
}
