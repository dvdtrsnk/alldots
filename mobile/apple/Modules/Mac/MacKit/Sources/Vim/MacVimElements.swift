import AppKit

/// A part of the screen with moves of its own, such as the time axis of the diary: `h j k l` move inside it until they
/// reach its edge, then they leave it.
@MainActor
public protocol MacVimScope: NSView {

    /// Answers whether the move was used.
    func vimMove(_ direction: MacVimDirection) -> Bool
}

/// The accessibility methods of a view, a cell or an element of SwiftUI, which declare no common type that has them.
@objc
private protocol Accessible {

    @objc
    optional func accessibilityRole() -> Any?
    @objc
    optional func accessibilitySubrole() -> Any?
    @objc
    optional func accessibilityLabel() -> Any?
    @objc
    optional func accessibilityTitle() -> Any?
    @objc
    optional func accessibilityIdentifier() -> Any?
    @objc
    optional func accessibilityFrame() -> NSRect
    @objc
    optional func accessibilityChildren() -> NSArray?
    @objc
    optional func accessibilityPerformPress() -> Bool
    @objc
    optional func accessibilityPerformShowMenu() -> Bool
    @objc
    optional func isAccessibilityEnabled() -> Bool
    @objc
    optional func isAccessibilityModal() -> Bool
}

/// What a view says about itself, which may be a plain or an attributed string.
private func text(_ value: Any??) -> String? {
    switch value {
    case let .some(.some(string as String)): string
    case let .some(.some(string as NSAttributedString)): string.string
    default: nil
    }
}

/// Something on the screen the cursor can stand on.
@MainActor
struct MacVimElement {

    // MARK: - Properties
    let object: AnyObject
    let role: String
    let name: String
    /// In screen coordinates.
    let frame: NSRect
    /// The scroll view it scrolls in, which shows it when it is out of sight.
    weak var scrollView: NSScrollView?
    /// Whether it can be seen where it is.
    let isShown: Bool

    var scope: (any MacVimScope)? { object as? any MacVimScope }

    /// Whether `scrollView` has more to show to its sides.
    static func scrollsSideways(_ scrollView: NSScrollView) -> Bool {
        (scrollView.documentView?.frame.width ?? 0) > scrollView.contentView.bounds.width + 1
    }

    /// Whether the cursor may stand on `frame` as far as the sides go: most of it, or of the room there is, lies within
    /// `visible`, or scrolling to the side brings it there. A page kept beside the window, such as the day before in
    /// the diary, is neither.
    private static func isWithinSides(_ frame: NSRect, of visible: NSRect, in scrollView: NSScrollView?) -> Bool {
        guard !visible.isEmpty else { return false }
        let overlap = min(frame.maxX, visible.maxX) - max(frame.minX, visible.minX)
        if overlap >= min(frame.width, visible.width) / 2 { return true }
        return scrollView.map(scrollsSideways) ?? false
    }

    /// The view the keyboard goes to when the element is a place to write in.
    var textInput: NSView? {
        if let view = object as? NSTextView { return view }
        if let field = object as? NSTextField, field.isEditable { return field }
        if let cell = object as? NSTextFieldCell, cell.isEditable { return cell.controlView }
        return nil
    }

    private var accessible: Accessible { unsafeBitCast(object, to: Accessible.self) }

    var currentFrame: NSRect {
        if let view = object as? NSView, let wrapper = Self.wrapper(of: view) { return wrapper.accessibilityFrame() }
        return accessible.accessibilityFrame?() ?? .zero
    }

    /// The scroll view that is only the box of a field, around the text view that grows inside it. A note scrolls with
    /// its page instead.
    private static func wrapper(of view: NSView) -> NSScrollView? {
        guard view is NSTextView, !(view is any MacVimTextHost), let scrollView = view.enclosingScrollView,
              scrollView.documentView === view else { return nil }
        return scrollView
    }

    func press() -> Bool { accessible.accessibilityPerformPress?() ?? false }

    func showMenu() -> Bool { accessible.accessibilityPerformShowMenu?() ?? false }

    // MARK: - Collecting
    private static let actionable: Set<String> = [
        "AXButton", "AXCheckBox", "AXRadioButton", "AXTextField", "AXTextArea", "AXComboBox", "AXPopUpButton",
        "AXMenuButton", "AXLink", "AXSlider", "AXDisclosureTriangle", "AXIncrementor", "AXColorWell",
        "AXDateTimeArea", "AXCell"
    ]
    private static let windowButtons: Set<String> = [
        "AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton"
    ]

    static func hasModalPanel(in window: NSWindow) -> Bool {
        guard let root = window.contentView else { return false }
        var collector = Collector(window: window)
        collector.walk(root, scrollView: nil, clip: window.frame, depth: 0)
        return !collector.modal.isEmpty
    }

    /// What the cursor can stand on in `window`, in the order of the tree. A modal panel keeps the cursor inside it.
    static func collect(in window: NSWindow) -> [MacVimElement] {
        guard let root = window.contentView else { return [] }
        var collector = Collector(window: window)
        collector.walk(root, scrollView: nil, clip: window.frame, depth: 0)
        // SwiftUI leaves views it hosts, such as a note or the message to Semp, out of the children it names.
        let named = collector.found.count
        collector.addTexts(under: root)
        if !collector.modal.isEmpty {
            let inside = collector.found[named...].filter { collector.modalFrame.contains($0.frame.center) }
            collector.modal += inside
        }
        let found = collector.modal.isEmpty ? collector.found : collector.modal
        // A container and its only control have one frame; the inner one is the control.
        var seen: [NSRect: Int] = [:]
        var result: [MacVimElement] = []
        for element in found {
            if let index = seen[element.frame] {
                result[index] = element
            } else {
                seen[element.frame] = result.count
                result.append(element)
            }
        }
        return result
    }

    @MainActor
    private struct Collector {

        let window: NSWindow
        var found: [MacVimElement] = []
        var modal: [MacVimElement] = []
        var modalFrame = NSRect.zero

        mutating func walk(_ object: AnyObject, scrollView: NSScrollView?, clip: NSRect, depth: Int) {
            guard depth < 60, found.count < 1_500 else { return }
            if let view = object as? NSView, view.isHidden || view.alphaValue < 0.05 || view is MacVimOverlayView {
                return
            }
            let node = unsafeBitCast(object, to: Accessible.self)
            let role = text(node.accessibilityRole?()) ?? ""
            let frame = node.accessibilityFrame?() ?? .zero
            if role == "AXScrollBar" || role == "AXMenu" || role == "AXToolbar" { return }
            var scrollView = scrollView
            var clip = clip
            if let scroll = object as? NSScrollView {
                scrollView = scroll
                clip = clip.intersection(frame)
            }
            let isScope = object is any MacVimScope
            let isEnabled = node.isAccessibilityEnabled?() ?? true
            let isWindowButton = Self.isWindowButton(node)
            if isScope || MacVimElement.actionable.contains(role) && isEnabled && !isWindowButton,
               frame.width > 11, frame.height > 11 {
                let shown = frame.intersection(clip)
                let isShown = !shown.isNull && shown.width * shown.height > 0.4 * frame.width * frame.height
                if isShown || scrollView != nil,
                   MacVimElement.isWithinSides(frame, of: clip.intersection(window.frame), in: scrollView) {
                    let names = [
                        node.accessibilityIdentifier?(), node.accessibilityLabel?(), node.accessibilityTitle?()
                    ]
                    let name = names.compactMap(text).joined(separator: "|")
                    found.append(MacVimElement(
                        object: object, role: role, name: name, frame: frame, scrollView: scrollView, isShown: isShown
                    ))
                }
                // What is inside a control is its face, not another control.
                if isScope || role == "AXTextField" || role == "AXTextArea" { return }
            }
            let start = found.count
            for child in node.accessibilityChildren?() ?? [] {
                walk(child as AnyObject, scrollView: scrollView, clip: clip, depth: depth + 1)
            }
            if node.isAccessibilityModal?() == true, found.count > start {
                modal = Array(found[start...])
                modalFrame = frame
            }
        }

        /// The places to write in among the views under `view` that the walk has not met.
        mutating func addTexts(under view: NSView) {
            guard !view.isHidden, view.alphaValue >= 0.05 else { return }
            addText(view)
            view.subviews.forEach { addTexts(under: $0) }
        }

        private mutating func addText(_ view: NSView) {
            let role: String
            if let text = view as? NSTextView, text.isEditable {
                role = "AXTextArea"
            } else if let field = view as? NSTextField, field.isEditable, field.isEnabled {
                role = "AXTextField"
            } else {
                return
            }
            let box = MacVimElement.wrapper(of: view) ?? view
            let frame = box.accessibilityFrame()
            let scrollView = box.enclosingScrollView
            let clip = scrollView.map { window.convertToScreen($0.convert($0.bounds, to: nil)) } ?? window.frame
            let visible = clip.intersection(window.frame)
            let shown = frame.intersection(visible)
            // Out of sight only where scrolling brings it back: not on a page that lies beside the window.
            guard frame.width > 11, frame.height > 11, !shown.isNull || scrollView != nil,
                  MacVimElement.isWithinSides(frame, of: visible, in: scrollView),
                  !found.contains(where: { $0.object === view || $0.textInput === view }) else { return }
            found.append(MacVimElement(
                object: view, role: role, name: view.accessibilityIdentifier(), frame: frame,
                scrollView: scrollView, isShown: !shown.isNull
            ))
        }

        private static func isWindowButton(_ node: Accessible) -> Bool {
            MacVimElement.windowButtons.contains(text(node.accessibilitySubrole?()) ?? "")
        }
    }
}

// MARK: - Spatial moves
extension MacVimElement {

    /// The element of `elements` that a move from `frame` in `direction` goes to: the nearest one on that side, one
    /// across from `frame` before one aside of it. Screen coordinates, so up is a greater `y`.
    static func target(
        from frame: NSRect, _ direction: MacVimDirection, in elements: [NSRect]
    ) -> Int? {
        var best: (index: Int, score: CGFloat)?
        for (index, other) in elements.enumerated() where other != frame {
            let ahead: CGFloat
            let gap: CGFloat
            let overlap: CGFloat
            let aside: CGFloat
            switch direction {
            case .down, .up:
                ahead = direction == .down ? frame.midY - other.midY : other.midY - frame.midY
                gap = direction == .down ? frame.minY - other.maxY : other.minY - frame.maxY
                overlap = min(frame.maxX, other.maxX) - max(frame.minX, other.minX)
                aside = abs(other.minX - frame.minX)
            case .left, .right:
                ahead = direction == .right ? other.midX - frame.midX : frame.midX - other.midX
                gap = direction == .right ? other.minX - frame.maxX : frame.minX - other.maxX
                overlap = min(frame.maxY, other.maxY) - max(frame.minY, other.minY)
                aside = abs(other.midY - frame.midY)
            }
            // On the far side of the middle, and not merely a part of or around the current one.
            guard ahead > 1, !other.contains(frame), !frame.contains(other) else { continue }
            let isSideways = direction == .left || direction == .right
            // `h` and `l` stay in their row.
            if isSideways, overlap <= 0 { continue }
            let score = max(gap, 0) + (overlap > 0 ? 0 : 1_000 - overlap * 2) + aside * (isSideways ? 0.5 : 0.1)
                + ahead * 0.01
            if best.map({ score < $0.score }) ?? true { best = (index, score) }
        }
        return best?.index
    }

    /// The first element as the screen is read: from the top, then from the left.
    static func first(of elements: [MacVimElement], last: Bool) -> Int? {
        let order = elements.indices.sorted { one, other in
            let (first, second) = (elements[one].frame, elements[other].frame)
            return abs(first.maxY - second.maxY) > 8 ? first.maxY > second.maxY : first.minX < second.minX
        }
        return last ? order.last : order.first
    }
}
