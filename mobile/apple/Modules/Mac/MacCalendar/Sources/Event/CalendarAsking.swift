import AppKit
import CoreKit
import MacKit

/// Asks and tells what the editing of an item needs, also when the page it began in is gone.
@MainActor
protocol CalendarAsking {

    /// Asks which occurrences of a repeating event a change is for; nil drops the change.
    func askScope(near window: NSWindow?, answer: @escaping @MainActor (CalendarChangeScope?) -> Void)
    /// The same question, answered before this returns.
    func askScopeNow() -> CalendarChangeScope?
    /// Says that a change was refused.
    func tell(_ failure: FailureKind?, near window: NSWindow?, done: @escaping @MainActor () -> Void)
}

/// The questions as sheets of the window, or as a window of their own when there is none left.
struct CalendarAlerts: CalendarAsking {

    // MARK: - CalendarAsking
    func askScope(near window: NSWindow?, answer: @escaping @MainActor (CalendarChangeScope?) -> Void) {
        show(scopeQuestion, near: window) { answer(scope(of: $0)) }
    }

    func askScopeNow() -> CalendarChangeScope? { scope(of: scopeQuestion.runModal()) }

    func tell(_ failure: FailureKind?, near window: NSWindow?, done: @escaping @MainActor () -> Void) {
        let alert = NSAlert()
        alert.messageText = String(localized: "calendar.problem.title", bundle: .module)
        alert.informativeText = failure.macMessage
        alert.addButton(withTitle: String(localized: "calendar.problem.dismiss", bundle: .module))
        show(alert, near: window) { _ in done() }
    }

    // MARK: - Private
    private var scopeQuestion: NSAlert {
        let alert = NSAlert()
        alert.messageText = String(localized: "calendar.scope.title", bundle: .module)
        alert.informativeText = String(localized: "calendar.scope.message", bundle: .module)
        alert.addButton(withTitle: String(localized: "calendar.scope.thisEvent", bundle: .module))
        alert.addButton(withTitle: String(localized: "calendar.scope.futureEvents", bundle: .module))
        // AppKit gives Escape only to a button titled Cancel in English.
        alert.addButton(withTitle: String(localized: "calendar.scope.cancel", bundle: .module)).keyEquivalent = "\u{1b}"
        return alert
    }

    private func scope(of response: NSApplication.ModalResponse) -> CalendarChangeScope? {
        switch response {
        case .alertFirstButtonReturn: .thisEvent
        case .alertSecondButtonReturn: .futureEvents
        default: nil
        }
    }

    private func show(
        _ alert: NSAlert, near window: NSWindow?, done: @escaping @MainActor (NSApplication.ModalResponse) -> Void
    ) {
        let place = window.flatMap { $0.isVisible ? $0 : nil } ?? NSApp.mainWindow
            ?? NSApp.orderedWindows.first { $0.isVisible && $0.canBecomeMain }
        if let place {
            alert.beginSheetModal(for: place, completionHandler: done)
        } else {
            done(alert.runModal())
        }
    }
}
