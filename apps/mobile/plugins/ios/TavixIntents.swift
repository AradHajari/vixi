import AppIntents
import Foundation

// "Ask Vixi" for Siri, Spotlight, Shortcuts and the Action Button. Compiled into the MAIN app target by
// plugins/with-tavix-intents.js (free Apple accounts cannot use App Groups or extensions).
//
// The intent runs in the app process (openAppWhenRun), stores the question in UserDefaults.standard and the app
// foregrounds. JS then reads and clears it through PhoneKit.takePendingAsk() and sends it as a chat message. The
// hand-off is never a URL, so another app or web page cannot make Vixi run a prompt by opening a link.

/// Must match PhoneKitModule.pendingAskKey.
let tavixPendingAskKey = "tavix.pendingAsk"

@available(iOS 16.0, *)
struct AskTutiIntent: AppIntent {
    static var title: LocalizedStringResource = "Ask Vixi"
    static var description = IntentDescription("Ask Vixi a question or give it a task.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Question", requestValueDialog: IntentDialog("What do you want to ask Vixi?"))
    var question: String

    static var parameterSummary: some ParameterSummary {
        Summary("Ask Vixi \(\.$question)")
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        let text = question.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty {
            UserDefaults.standard.set(String(text.prefix(4000)), forKey: tavixPendingAskKey)
        }
        return .result()
    }
}

// Calendar / Today intents. No App Group in this build, so both use UserDefaults.standard of the app process:
// - "Add todo" appends to `tavix.pendingTodos` ([String]); JS drains it (PhoneKit.takePendingTodos) and POSTs /v1/todos
//   with plannedFor = today.
// - "What's next" reads `tavix.timeSnapshot` (JSON string, the WidgetSnapshot shape of apps/mobile-cap
//   src/host/time-reminders.ts) that JS writes (PhoneKit.setTimeSnapshot) whenever events/todos refresh.
let tavixPendingTodosKey = "tavix.pendingTodos"
let tavixTimeSnapshotKey = "tavix.timeSnapshot"

@available(iOS 16.0, *)
struct TavixAddTodoIntent: AppIntent {
    static var title: LocalizedStringResource = "Add todo"
    static var description = IntentDescription("Add a todo to your Today list in Vixi.")
    static var openAppWhenRun: Bool = false

    @Parameter(title: "Todo", requestValueDialog: IntentDialog("What should I add?"))
    var todo: String

    static var parameterSummary: some ParameterSummary {
        Summary("Add \(\.$todo) to Today")
    }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let text = String(todo.trimmingCharacters(in: .whitespacesAndNewlines).prefix(500))
        guard !text.isEmpty else { return .result(dialog: "Nothing to add.") }
        let d = UserDefaults.standard
        var q = d.stringArray(forKey: tavixPendingTodosKey) ?? []
        q.append(text)
        d.set(Array(q.suffix(50)), forKey: tavixPendingTodosKey)
        return .result(dialog: "Added “\(text)” to Today.")
    }
}

private struct TavixTimeSnapshot: Decodable {
    struct Event: Decodable { var title: String; var start: String; var end: String; var allDay: Bool }
    struct Todo: Decodable { var title: String; var done: Bool }
    var signedIn: Bool
    var events: [Event]
    var todos: [Todo]
}

@available(iOS 16.0, *)
struct TavixWhatsNextIntent: AppIntent {
    static var title: LocalizedStringResource = "What's next"
    static var description = IntentDescription("Hear your next event and how many todos are left today.")
    static var openAppWhenRun: Bool = false

    func perform() async throws -> some IntentResult & ProvidesDialog {
        .result(dialog: IntentDialog(stringLiteral: Self.spoken(Date())))
    }

    static func spoken(_ now: Date) -> String {
        guard let raw = UserDefaults.standard.string(forKey: tavixTimeSnapshotKey), let data = raw.data(using: .utf8),
              let snap = try? JSONDecoder().decode(TavixTimeSnapshot.self, from: data), snap.signedIn
        else { return "Open Vixi AI and sign in first." }
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        let parse = { (s: String) in iso.date(from: s) ?? plain.date(from: s) }
        let tf = DateFormatter()
        tf.timeStyle = .short
        tf.dateStyle = .none
        let next = snap.events.filter { !$0.allDay && (parse($0.end) ?? .distantPast) > now }.prefix(2)
        var parts: [String] = []
        if let a = next.first, let s = parse(a.start) {
            parts.append(s <= now ? "\(a.title) is on now" : "Next is \(a.title)\(Calendar.current.isDateInToday(s) ? "" : " tomorrow") at \(tf.string(from: s))")
            if next.count > 1, let b = next.last, let bs = parse(b.start) { parts.append("then \(b.title) at \(tf.string(from: bs))") }
        } else {
            parts.append("Nothing else on your calendar today")
        }
        let open = snap.todos.filter { !$0.done }
        let todos = open.isEmpty ? "No todos left today." : open.count == 1 ? "1 todo left: \(open[0].title)." : "\(open.count) todos left today."
        return parts.joined(separator: ", ") + ". " + todos
    }
}

@available(iOS 16.0, *)
struct TavixShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AskTutiIntent(),
            phrases: [
                "Ask \(.applicationName)",
                "Ask Vixi in \(.applicationName)",
                "Talk to Vixi in \(.applicationName)",
                "Hey \(.applicationName)",
            ],
            shortTitle: "Ask Vixi",
            systemImageName: "sparkles"
        )
        AppShortcut(
            intent: TavixAddTodoIntent(),
            phrases: ["Add a todo in \(.applicationName)", "Add to my \(.applicationName) list", "New todo in \(.applicationName)"],
            shortTitle: "Add todo",
            systemImageName: "checklist"
        )
        AppShortcut(
            intent: TavixWhatsNextIntent(),
            phrases: ["What's next in \(.applicationName)", "What's next on \(.applicationName)", "What's on my \(.applicationName) calendar"],
            shortTitle: "What's next",
            systemImageName: "calendar"
        )
    }
}
