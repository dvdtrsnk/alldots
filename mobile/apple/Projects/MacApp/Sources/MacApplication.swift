import AppKit
import MacKit

/// The app's `NSApplication`: the Vim mode reads every key before the menu, the windows and the pages do.
final class MacApplication: NSApplication {

    override func sendEvent(_ event: NSEvent) {
        if MacVimController.shared.handle(event) { return }
        super.sendEvent(event)
    }
}
