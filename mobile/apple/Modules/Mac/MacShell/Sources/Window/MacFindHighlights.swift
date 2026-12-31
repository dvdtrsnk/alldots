import AppKit

/// Marks the matches of a search over the page, the current one stronger. The marks follow the page while it scrolls
/// and lie over no other part of the window.
@MainActor
final class MacFindHighlights {

    // MARK: - Properties
    private var overlay: Overlay?
    private var observations: [NSObjectProtocol] = []

    // MARK: - Methods
    func show(_ matches: [MacFindMatch], current: Int, over page: NSView?) {
        guard let page, let content = page.window?.contentView else { return remove() }
        let overlay = overlay ?? Overlay()
        self.overlay = overlay
        if overlay.superview !== content { content.addSubview(overlay) }
        overlay.frame = content.bounds
        overlay.autoresizingMask = [.width, .height]
        overlay.page = page
        overlay.marks = matches.enumerated().map { (frame: $0.element.frame, isCurrent: $0.offset == current) }
        follow(matches)
        overlay.needsDisplay = true
        // Once the page has scrolled to the match.
        DispatchQueue.main.async { [weak overlay] in overlay?.needsDisplay = true }
    }

    func remove() {
        observations.forEach(NotificationCenter.default.removeObserver)
        observations = []
        overlay?.removeFromSuperview()
        overlay = nil
    }

    // MARK: - Private
    private func follow(_ matches: [MacFindMatch]) {
        observations.forEach(NotificationCenter.default.removeObserver)
        observations = []
        var seen: Set<ObjectIdentifier> = []
        for clip in matches.compactMap({ $0.place.scrollView?.contentView })
        where seen.insert(ObjectIdentifier(clip)).inserted {
            clip.postsBoundsChangedNotifications = true
            observations.append(NotificationCenter.default.addObserver(
                forName: NSView.boundsDidChangeNotification, object: clip, queue: .main
            ) { [weak self] _ in MainActor.assumeIsolated { self?.overlay?.needsDisplay = true } })
        }
    }

    private final class Overlay: NSView {

        weak var page: NSView?
        var marks: [(frame: () -> NSRect?, isCurrent: Bool)] = []

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func draw(_ dirtyRect: NSRect) {
            guard let window, let page else { return }
            // Below the bars of the window, which the page scrolls under.
            let insets = page.subviews.first { !$0.isHidden }?.safeAreaInsets ?? NSEdgeInsets()
            var shown = page.bounds
            shown.origin.x += insets.left
            shown.size.width -= insets.left
            shown.origin.y += page.isFlipped ? insets.top : 0
            shown.size.height -= insets.top
            NSBezierPath(rect: convert(shown, from: page)).addClip()
            for mark in marks {
                guard let screen = mark.frame() else { continue }
                let rect = convert(window.convertFromScreen(screen), from: nil).insetBy(dx: -2, dy: -1)
                let color = mark.isCurrent ? NSColor.systemOrange : NSColor.systemYellow
                color.withAlphaComponent(mark.isCurrent ? 0.45 : 0.3).setFill()
                NSBezierPath(roundedRect: rect, xRadius: 3, yRadius: 3).fill()
            }
        }
    }
}
