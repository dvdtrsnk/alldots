import AppKit
import CoreKit
import MacKit

/// Asks and tells what the editing of an item needs, also when the page it began in is gone.
@MainActor
protocol CalendarAsking: AnyObject {

    /// Asks which occurrences of a repeating event a change is for; nil drops the change.
    func askScope(near window: NSWindow?, answer: @escaping @MainActor (CalendarChangeScope?) -> Void)
    /// Asks whether a change of the invited people is for one occurrence only; nil drops the change.
    func askOccurrence(near window: NSWindow?, answer: @escaping @MainActor (Bool?) -> Void)
    /// Says that a change was refused.
    func tell(_ failure: FailureKind?, near window: NSWindow?, done: @escaping @MainActor () -> Void)
    /// Says that a change of an event synced with another member's calendar was refused.
    func tellBindingRefused(near window: NSWindow?, done: @escaping @MainActor () -> Void)
    /// Takes away what is on screen; a question is then answered with nil.
    func withdraw()
}

/// The questions as sheets of the window, or as a window of their own when there is none left.
@MainActor
final class CalendarAlerts {

    // MARK: - Properties
    private var shown: [NSAlert] = []

    // MARK: - Private
    private func question(_ title: String.LocalizationValue, buttons: [String.LocalizationValue]) -> NSAlert {
        let alert = NSAlert()
        alert.messageText = String(localized: title, bundle: .module)
        buttons.forEach { alert.addButton(withTitle: String(localized: $0, bundle: .module)) }
        // AppKit gives Escape only to a button titled Cancel in English.
        alert.addButton(withTitle: String(localized: "calendar.scope.cancel", bundle: .module)).keyEquivalent = "\u{1b}"
        return alert
    }

    private func showProblem(_ message: String, near window: NSWindow?, done: @escaping @MainActor () -> Void) {
        let alert = NSAlert()
        alert.messageText = String(localized: "calendar.problem.title", bundle: .module)
        alert.informativeText = message
        alert.addButton(withTitle: String(localized: "calendar.problem.dismiss", bundle: .module))
        show(alert, near: window) { _ in done() }
    }

    private func show(
        _ alert: NSAlert, near window: NSWindow?, done: @escaping @MainActor (NSApplication.ModalResponse) -> Void
    ) {
        shown.append(alert)
        let finish = { @MainActor [weak self] (response: NSApplication.ModalResponse) in
            self?.shown.removeAll { $0 === alert }
            done(response)
        }
        let place = window.flatMap { $0.isVisible ? $0 : nil } ?? NSApp.mainWindow
            ?? NSApp.orderedWindows.first { $0.isVisible && $0.canBecomeMain }
        if let place {
            alert.beginSheetModal(for: place, completionHandler: finish)
        } else {
            finish(alert.runModal())
        }
    }
}

// MARK: - Protocol conformance
extension CalendarAlerts: CalendarAsking {

    func askScope(near window: NSWindow?, answer: @escaping @MainActor (CalendarChangeScope?) -> Void) {
        let alert = question(
            "calendar.scope.title", buttons: ["calendar.scope.thisEvent", "calendar.scope.futureEvents"]
        )
        alert.informativeText = String(localized: "calendar.scope.message", bundle: .module)
        show(alert, near: window) { response in
            switch response {
            case .alertFirstButtonReturn: answer(.thisEvent)
            case .alertSecondButtonReturn: answer(.futureEvents)
            default: answer(nil)
            }
        }
    }

    func askOccurrence(near window: NSWindow?, answer: @escaping @MainActor (Bool?) -> Void) {
        let alert = question(
            "details.invitees.scope", buttons: ["details.attendance.thisEvent", "details.attendance.allEvents"]
        )
        show(alert, near: window) { response in
            switch response {
            case .alertFirstButtonReturn: answer(true)
            case .alertSecondButtonReturn: answer(false)
            default: answer(nil)
            }
        }
    }

    func tell(_ failure: FailureKind?, near window: NSWindow?, done: @escaping @MainActor () -> Void) {
        showProblem(failure.macMessage, near: window, done: done)
    }

    func tellBindingRefused(near window: NSWindow?, done: @escaping @MainActor () -> Void) {
        showProblem(String(localized: "details.binding.refused", bundle: .module), near: window, done: done)
    }

    func withdraw() {
        for alert in shown {
            if let parent = alert.window.sheetParent {
                parent.endSheet(alert.window, returnCode: .cancel)
            } else if NSApp.modalWindow === alert.window {
                NSApp.abortModal()
            }
        }
    }
}
