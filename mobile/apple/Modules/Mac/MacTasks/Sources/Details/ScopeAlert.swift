import AppKit
import CoreKit

/// The question the system Calendar asks too, as a sheet of the window or, without one, on its own.
enum ScopeAlert {

    @MainActor
    static func ask() async -> CalendarChangeScope? {
        let alert = NSAlert()
        alert.messageText = String(localized: "details.scope.title", bundle: .module)
        alert.informativeText = String(localized: "details.scope.message", bundle: .module)
        alert.addButton(withTitle: String(localized: "details.scope.thisEvent", bundle: .module))
        alert.addButton(withTitle: String(localized: "details.scope.futureEvents", bundle: .module))
        alert.addButton(withTitle: String(localized: "details.scope.cancel", bundle: .module))
        // A popover's window goes away with the popover, so the sheet belongs to the window under it.
        let window = NSApp.mainWindow
        let answer = if let window, window.attachedSheet == nil {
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
