import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The windows messages are written in, one for each message.
@MainActor
final class MailComposeWindows: NSObject {

    // MARK: - Properties
    static let shared = MailComposeWindows()
    private var editors: [NSWindow: Editor] = [:]

    /// Messages whose place went away, on their way to the drafts.
    private var kept: [MailComposition] = []

    private struct Editor {

        let composition: MailComposition
        let session: MailComposeSession
    }

    // MARK: - Methods
    /// Opens a window on `start`, or brings the one that writes the same draft to the front.
    func open(_ start: MailComposeStart, address: String?, models: any ScreenModelFactory) {
        if case .draft = start, let window = editors.first(where: { $0.value.composition.start == start })?.key {
            return window.makeKeyAndOrderFront(nil)
        }
        show(MailComposition(start: start, address: address, models: models))
    }

    /// Takes over a message whose place went away without asking. One that cannot be saved comes back in a window.
    func keep(_ composition: MailComposition) {
        guard !composition.isFinished, !kept.contains(where: { $0 === composition }) else { return }
        MacOpenWork.shared.register(self)
        kept.append(composition)
        Task {
            let isKept = await composition.keep()
            guard let index = kept.firstIndex(where: { $0 === composition }) else { return }
            kept.remove(at: index)
            if !isKept { show(composition) }
        }
    }

    private func show(_ composition: MailComposition) {
        MacOpenWork.shared.register(self)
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
            composition: composition,
            session: session,
            onTitle: { [weak window] in window?.title = $0 },
            close: { [weak window] in window?.close() }
        )
        let controller = NSHostingController(rootView: editor
            .environment(\.macPagePlacement, .window)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .appAppearance())
        controller.sizingOptions = []
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 640, height: 580))
        place(window)
        editors[window] = Editor(composition: composition, session: session)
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

// MARK: - Open work
extension MailComposeWindows: MacWorkKeeping {

    var hasWork: Bool { !kept.isEmpty || editors.values.contains { $0.composition.losesWriting } }

    /// Saves every message to the drafts. For one that cannot be saved the person decides whether to quit anyway.
    func finish() async -> Bool {
        while !kept.isEmpty { try? await Task.sleep(for: .milliseconds(40)) }
        var isEverythingKept = true
        for editor in editors.values where editor.composition.losesWriting {
            editor.composition.save()
            isEverythingKept = await editor.composition.saved() && isEverythingKept
        }
        return isEverythingKept || quitsAnyway()
    }

    func sessionEnded() {
        kept = []
        for (window, editor) in editors {
            editor.composition.finish()
            window.close()
        }
    }

    private func quitsAnyway() -> Bool {
        let alert = NSAlert()
        alert.messageText = mailText("mail.compose.quit.title")
        alert.informativeText = mailText("mail.compose.quit.message")
        alert.addButton(withTitle: mailText("mail.compose.quit.stay"))
        alert.addButton(withTitle: mailText("mail.compose.quit.leave")).hasDestructiveAction = true
        return alert.runModal() == .alertSecondButtonReturn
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
