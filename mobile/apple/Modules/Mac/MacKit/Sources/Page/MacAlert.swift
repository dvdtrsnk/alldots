import AppKit

/// Something to tell the person or to ask, as a sheet of one window. It is AppKit's because it is raised by work that
/// outlives the row or the menu it began in, so there is no view left to hold a SwiftUI alert.
public struct MacAlert: Equatable, Sendable {

    // MARK: - Properties
    public let title: String
    public let message: String
    /// Nil for something that is only told.
    public let confirm: String?
    public let cancel: String?
    public let isDestructive: Bool

    // MARK: - Init
    public init(
        title: String, message: String, confirm: String? = nil, cancel: String? = nil, isDestructive: Bool = false
    ) {
        self.title = title
        self.message = message
        self.confirm = confirm
        self.cancel = cancel
        self.isDestructive = isDestructive
    }

    // MARK: - Methods
    /// Shows the alert over `window`, on its own without one, and answers whether the person confirmed it. A sheet
    /// whose task is cancelled closes and counts as not confirmed.
    @MainActor
    @discardableResult
    public func present(over window: NSWindow?) async -> Bool {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        if let confirm {
            let button = alert.addButton(withTitle: confirm)
            button.hasDestructiveAction = isDestructive
            // AppKit gives Return to the first button, and what cannot be taken back asks for more than a key.
            if isDestructive { button.keyEquivalent = "" }
        }
        // AppKit gives Escape only to a button called "Cancel".
        if let cancel { alert.addButton(withTitle: cancel).keyEquivalent = "\u{1b}" }
        guard let window, window.isVisible else { return alert.runModal() == .alertFirstButtonReturn }
        guard !Task.isCancelled else { return false }
        let answer = await withTaskCancellationHandler {
            await withCheckedContinuation { answered in
                alert.beginSheetModal(for: window) { answered.resume(returning: $0) }
                // Cancelled before the sheet was there, when there was nothing to close yet.
                if Task.isCancelled { window.endSheet(alert.window, returnCode: .abort) }
            }
        } onCancel: {
            Task { @MainActor in window.endSheet(alert.window, returnCode: .abort) }
        }
        return answer == .alertFirstButtonReturn
    }
}
