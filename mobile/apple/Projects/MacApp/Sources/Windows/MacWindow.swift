import AppKit
import MacKit

/// A main window: its content reaches under the title bar, whose place the tabs take, so the window's three buttons
/// stand in the middle of the strip and only the strip's empty parts move the window.
final class MacWindow: NSWindow {

    // MARK: - Properties
    /// What Escape does when nothing on the page used it; answers whether it did something.
    var escape: @MainActor () -> Bool = { false }

    // MARK: - Init
    init() {
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        isReleasedWhenClosed = false
        titleVisibility = .hidden
        titlebarAppearsTransparent = true
        isMovable = false
        minSize = NSSize(width: 900, height: 600)
        collectionBehavior = [.fullScreenPrimary]
        for name in [NSWindow.didResizeNotification, NSWindow.didBecomeKeyNotification,
                     NSWindow.didResignKeyNotification, NSWindow.didExitFullScreenNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(placeButtons), name: name, object: self)
        }
    }

    // MARK: - Keys
    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53, escape() { return }
        super.keyDown(with: event)
    }

    // MARK: - Buttons
    override var title: String {
        didSet { placeButtons() }
    }

    /// AppKit puts the buttons back whenever it lays the title bar out.
    @objc
    func placeButtons() {
        guard
            !styleMask.contains(.fullScreen), let close = standardWindowButton(.closeButton),
            let bar = close.superview, let container = bar.superview
        else { return }
        let height = MacMetrics.tabStripHeight
        var frame = container.frame
        frame.size.height = height
        frame.origin.y = self.frame.height - height
        if container.frame != frame { container.frame = frame }
        for (index, kind) in [ButtonType.closeButton, .miniaturizeButton, .zoomButton].enumerated() {
            guard let button = standardWindowButton(kind) else { continue }
            let origin = NSPoint(x: 13 + CGFloat(index) * 20, y: (height - button.frame.height) / 2)
            if button.frame.origin != origin { button.setFrameOrigin(origin) }
        }
    }
}
