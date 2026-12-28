import AppKit

/// A swipe of two fingers to the side over a page, which goes back or forward as in a browser. It is decided by its
/// first points: one that starts up or down, or towards a side with nothing there, scrolls the page as ever.
struct MacSwipe {

    // MARK: - Direction
    enum Direction {

        case back
        case forward
    }

    // MARK: - Constants
    /// How far the fingers move before the swipe goes to the other page when they are lifted.
    static let distance: CGFloat = 90
    private static let decision: CGFloat = 6

    // MARK: - Properties
    /// Nil until the swipe is decided, and for one that scrolls.
    private(set) var direction: Direction?
    private var isDecided = false
    private var moved = CGSize.zero
    /// Whether the gesture turned out to scroll the page.
    var isScroll: Bool { isDecided && direction == nil }
    /// 0 at the start, 1 once lifting the fingers goes to the other page.
    var progress: CGFloat {
        switch direction {
        case .back: min(max(moved.width / Self.distance, 0), 1)
        case .forward: min(max(-moved.width / Self.distance, 0), 1)
        case nil: 0
        }
    }

    // MARK: - Methods
    /// Takes a move of the fingers, `delta.width` to the right.
    mutating func move(_ delta: CGSize, canGo: (Direction) -> Bool) {
        moved.width += delta.width
        moved.height += delta.height
        guard !isDecided, max(abs(moved.width), abs(moved.height)) >= Self.decision else { return }
        isDecided = true
        let wanted = moved.width > 0 ? Direction.back : .forward
        if abs(moved.width) > abs(moved.height) * 1.5, canGo(wanted) { direction = wanted }
    }
}

/// The arrow that slides in from the edge during a swipe and fills once lifting the fingers goes to the other page.
final class MacSwipeArrow: NSView {

    // MARK: - Properties
    private static let size: CGFloat = 36
    private let direction: MacSwipe.Direction
    private let image = NSImageView()

    // MARK: - Init
    init(_ direction: MacSwipe.Direction) {
        self.direction = direction
        super.init(frame: NSRect(x: 0, y: 0, width: Self.size, height: Self.size))
        let name = direction == .back ? "chevron.left" : "chevron.right"
        image.image = NSImage(systemSymbolName: name, accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: 15, weight: .semibold))
        image.frame = bounds
        addSubview(image)
        wantsLayer = true
        layer?.cornerRadius = Self.size / 2
        layer?.shadowOpacity = 0.22
        layer?.shadowRadius = 5
        layer?.shadowOffset = CGSize(width: 0, height: -1)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - Methods
    /// Shows it at the edge of `area`, the part of the page beside the bars.
    func show(_ progress: CGFloat, in area: NSRect) {
        let isReady = progress >= 1
        let inset = -Self.size + progress * (Self.size + 14)
        setFrameOrigin(NSPoint(
            x: direction == .back ? area.minX + inset : area.maxX - Self.size - inset,
            y: area.midY - Self.size / 2
        ))
        image.contentTintColor = isReady ? .white : .secondaryLabelColor
        effectiveAppearance.performAsCurrentDrawingAppearance {
            layer?.backgroundColor = (isReady ? NSColor.controlAccentColor : .controlBackgroundColor).cgColor
        }
    }

    // MARK: - NSView
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}
