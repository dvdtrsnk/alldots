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
    private let openWork: MacOpenWork
    private var editors: [NSWindow: Editor] = [:]
    /// Every message being written, also in a page or the quick create panel.
    private let compositions = NSHashTable<MailComposition>.weakObjects()

    /// Messages whose place went away, on their way to the drafts.
    private var kept: [MailComposition] = []

    private struct Editor {

        let composition: MailComposition
        let session: MailComposeSession
    }

    // MARK: - Init
    init(openWork: MacOpenWork = .shared) {
        self.openWork = openWork
    }

    // MARK: - Methods
    /// Opens a window on `start`, or brings the one that writes the same draft to the front.
    func open(_ start: MailComposeStart, letter: MailLetter, models: any ScreenModelFactory) {
        if case .draft = start, let window = editors.first(where: { $0.value.composition.start == start })?.key {
            return window.makeKeyAndOrderFront(nil)
        }
        show(following(MailComposition(start: start, letter: letter, models: models)))
    }

    /// Counts `composition` as open work for as long as it lives, and hands it back.
    func following(_ composition: MailComposition) -> MailComposition {
        openWork.register(self)
        compositions.add(composition)
        return composition
    }

    /// Takes over a message whose place went away without asking. One that cannot be saved comes back in a window.
    func keep(_ composition: MailComposition) {
        guard !composition.isFinished, !kept.contains(where: { $0 === composition }) else { return }
        kept.append(composition)
        Task {
            let isKept = await composition.keep()
            guard let index = kept.firstIndex(where: { $0 === composition }) else { return }
            kept.remove(at: index)
            if !isKept { show(composition) }
        }
    }

    private func show(_ composition: MailComposition) {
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

// MARK: - Protocol conformance
extension MailComposeWindows: MacWorkKeeping {

    var hasWork: Bool { !kept.isEmpty || compositions.allObjects.contains(where: \.losesWriting) }

    /// Saves every message to the drafts. For one that cannot be saved the person decides whether to leave it.
    func finish() async -> Bool {
        while !kept.isEmpty { try? await Task.sleep(for: .milliseconds(40)) }
        var isEverythingKept = true
        for composition in compositions.allObjects where composition.losesWriting {
            isEverythingKept = await composition.saveToDrafts() && isEverythingKept
        }
        return isEverythingKept || leavesAnyway()
    }

    func sessionEnded() {
        kept = []
        // One that is finished is not kept when its page goes, so it cannot come back in a window of its own.
        compositions.allObjects.forEach { $0.finish() }
        editors.keys.forEach { $0.close() }
    }

    private func leavesAnyway() -> Bool {
        let signsOut = openWork.isSigningOut
        let alert = NSAlert()
        alert.messageText = mailText("mail.compose.quit.title")
        alert.informativeText = mailText(signsOut ? "mail.compose.signOut.message" : "mail.compose.quit.message")
        alert.addButton(withTitle: mailText("mail.compose.quit.stay"))
        let leave = mailText(signsOut ? "mail.compose.signOut.leave" : "mail.compose.quit.leave")
        alert.addButton(withTitle: leave).hasDestructiveAction = true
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
