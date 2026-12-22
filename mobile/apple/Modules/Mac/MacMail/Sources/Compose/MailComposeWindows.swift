import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The windows messages are written in, one for each message.
@MainActor
final class MailComposeWindows: NSObject, ObservableObject {

    // MARK: - Properties
    static let shared = MailComposeWindows()
    /// Counts what the editors may have changed in the drafts: one was saved or its window closed.
    @Published private(set) var changes = 0
    private var editors: [NSWindow: Editor] = [:]

    private struct Editor {

        let start: MailComposeStart
        let session: MailComposeSession
    }

    // MARK: - Methods
    /// Opens a window on `start`, or brings the one that writes the same draft to the front. `environment` is that of
    /// the page that asked, so that the editor reaches the same app.
    func open(_ start: MailComposeStart, address: String?, models: any ScreenModelFactory, navigator: MacNavigator) {
        if case .draft = start, let window = editors.first(where: { $0.value.start == start })?.key {
            return window.makeKeyAndOrderFront(nil)
        }
        let session = MailComposeSession()
        let window = MailComposeWindow(
            contentRect: NSRect(x: 0, y: 0, width: 640, height: 580),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.title = mailText("mail.compose.title")
        window.titlebarAppearsTransparent = true
        window.backgroundColor = NSColor(MacColors.page)
        window.tabbingMode = .disallowed
        window.minSize = NSSize(width: 460, height: 380)
        window.delegate = self
        let editor = MailComposeView(
            start: start,
            address: address,
            models: models,
            session: session,
            onTitle: { [weak window] in window?.title = $0 },
            onSave: { [weak self] in self?.changes += 1 },
            close: { [weak window] in window?.close() }
        )
        let controller = NSHostingController(rootView: editor
            .environment(\.macNavigator, navigator)
            .environment(\.screenModels, models)
            .environment(\.macPagePlacement, .window)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .appAppearance())
        controller.sizingOptions = []
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 640, height: 580))
        place(window)
        editors[window] = Editor(start: start, session: session)
        window.makeKeyAndOrderFront(nil)
    }

    /// Over the window that asked for it, each new one a step beside the last.
    private func place(_ window: NSWindow) {
        guard let parent = NSApp.mainWindow, let screen = parent.screen else { return window.center() }
        let step = CGFloat(editors.count % 6) * 24
        let origin = NSPoint(
            x: parent.frame.midX - window.frame.width / 2 + step,
            y: parent.frame.midY - window.frame.height / 2 - step
        )
        window.setFrame(
            window.constrainFrameRect(NSRect(origin: origin, size: window.frame.size), to: screen), display: false
        )
    }
}

// MARK: - NSWindowDelegate
extension MailComposeWindows: NSWindowDelegate {

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        editors[sender]?.session.requestClose()
        return false
    }

    func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        editors[window] = nil
        changes += 1
        // The editor ends its work with the window, not when AppKit lets go of it.
        window.contentViewController = nil
    }
}

/// Closes on ⌘W by itself: the menu bar's Close belongs to the tabs of the main windows.
private final class MailComposeWindow: NSWindow {

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if modifiers == .command && event.charactersIgnoringModifiers == "w" {
            performClose(nil)
            return true
        }
        return super.performKeyEquivalent(with: event)
    }
}
