import AppKit
import CoreKit

/// The question the system Calendar asks too, as a sheet of the window of the details. It stands on its own once that
/// window is gone or while it shows another sheet.
enum ScopeAlert {

    @MainActor
    static func ask(over window: NSWindow?) async -> CalendarChangeScope? {
        let alert = NSAlert()
        alert.messageText = String(localized: "details.scope.title", bundle: .module)
        alert.informativeText = String(localized: "details.scope.message", bundle: .module)
        alert.addButton(withTitle: String(localized: "details.scope.thisEvent", bundle: .module))
        alert.addButton(withTitle: String(localized: "details.scope.futureEvents", bundle: .module))
        alert.addButton(withTitle: String(localized: "details.scope.cancel", bundle: .module))
        let answer = if let window, window.isVisible, window.attachedSheet == nil {
            await alert.beginSheetModal(for: window)
        } else {
            alert.runModal()
        }
        switch answer {
        case .alertFirstButtonReturn: return .thisEvent
        case .alertSecondButtonReturn: return .futureEvents
        default: return nil
        }
    }
}
