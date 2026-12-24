import AppKit
import MacKit
import SwiftUI

/// Text to read and select: a reply or a message of the person. It is an `NSTextView` because SwiftUI's `Text` lets a
/// selection reach no further than one paragraph and draws neither tables nor boxes inside a text.
struct SempTextView: NSViewRepresentable {

    // MARK: - Dependencies
    let text: NSAttributedString
    /// Whether the text takes the whole width it is offered, or hugs its longest line.
    let fillsWidth: Bool
    var openLink: @MainActor (URL) -> Void = { _ in }
    /// What the context menu offers above the system's own items.
    var actions: [SempTextAction] = []
    /// What the context menu shares: the whole message, whatever is selected.
    var shared: String?

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> SempReadingTextView { SempReadingTextView() }

    func updateNSView(_ view: SempReadingTextView, context: Context) {
        view.openLink = openLink
        view.actions = actions
        view.shared = shared
        view.show(text)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: SempReadingTextView, context: Context) -> CGSize? {
        nsView.show(text)
        let width = min(proposal.width ?? .infinity, 10_000)
        let size = nsView.size(fitting: width)
        // One point more than the longest line, so that rounding does not wrap it in the frame it then gets.
        return CGSize(width: fillsWidth ? width : min(size.width + 1, width), height: size.height)
    }
}

/// One item of the context menu of a message.
struct SempTextAction {

    let title: String
    let run: @MainActor () -> Void
}

/// The text view of a message: it does not scroll, draws no background, lets go of its selection with the focus and
/// shows a copy button over the code the pointer is on.
final class SempReadingTextView: NSTextView, NSTextViewDelegate, MacReadOnlyText {

    // MARK: - Properties
    var openLink: @MainActor (URL) -> Void = { _ in }
    var actions: [SempTextAction] = []
    var shared: String?
    /// The size of the text in every width it was asked for.
    private var measured: [CGFloat: CGSize] = [:]
    private let copyButton = SempCopyCodeButton()
    private var tracking: NSTrackingArea?

    // MARK: - Init
    init() {
        // Text blocks and tables are laid out by TextKit 1 only.
        let storage = NSTextStorage()
        let manager = NSLayoutManager()
        let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        storage.addLayoutManager(manager)
        manager.addTextContainer(container)
        super.init(frame: .zero, textContainer: container)
        isEditable = false
        isSelectable = true
        drawsBackground = false
        textContainerInset = .zero
        isVerticallyResizable = false
        isHorizontallyResizable = false
        linkTextAttributes = [.cursor: NSCursor.pointingHand]
        delegate = self
        copyButton.isHidden = true
        addSubview(copyButton)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - Methods
    func show(_ text: NSAttributedString) {
        guard let textStorage, !textStorage.isEqual(to: text) else { return }
        textStorage.setAttributedString(text)
        copyButton.isHidden = true
        measured = [:]
    }

    func size(fitting width: CGFloat) -> CGSize {
        if let size = measured[width] { return size }
        guard let textStorage else { return .zero }
        let size = SempTextMeasure.size(of: textStorage, fitting: width)
        measured[width] = size
        return size
    }

    // MARK: - NSView
    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        textContainer?.size = CGSize(width: newSize.width, height: .greatestFiniteMagnitude)
    }

    override func resignFirstResponder() -> Bool {
        // The context menu keeps the selection; only the focus elsewhere ends it.
        setSelectedRange(NSRange(location: 0, length: 0))
        return super.resignFirstResponder()
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        guard let menu = super.menu(for: event) else { return nil }
        menu.items.filter(\.editsText).forEach(menu.removeItem)
        var actions = actions
        if let (block, _) = code(at: convert(event.locationInWindow, from: nil)) {
            let title = String(localized: "semp.code.copy", bundle: .module)
            actions.insert(SempTextAction(title: title) { SempPasteboard.copy(block.code) }, at: 0)
        }
        for (index, action) in actions.enumerated() {
            let item = NSMenuItem(title: action.title, action: #selector(runAction), keyEquivalent: "")
            item.target = self
            item.representedObject = SempMenuAction(action)
            menu.insertItem(item, at: index)
        }
        if let shared {
            menu.insertItem(NSSharingServicePicker(items: [shared]).standardShareMenuItem, at: actions.count)
            menu.insertItem(.separator(), at: actions.count + 1)
        } else if !actions.isEmpty {
            menu.insertItem(.separator(), at: actions.count)
        }
        return menu
    }

    @objc
    private func runAction(_ item: NSMenuItem) {
        (item.representedObject as? SempMenuAction)?.action.run()
    }

    // MARK: - NSTextViewDelegate
    func textView(_ textView: NSTextView, clickedOnLink link: Any, at charIndex: Int) -> Bool {
        guard let url = link as? URL ?? (link as? String).flatMap(URL.init) else { return false }
        openLink(url)
        return true
    }

    // MARK: - Code under the pointer
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(
            rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self
        )
        addTrackingArea(area)
        tracking = area
    }

    override func mouseMoved(with event: NSEvent) {
        super.mouseMoved(with: event)
        showCopyButton(at: convert(event.locationInWindow, from: nil))
    }

    override func mouseExited(with event: NSEvent) {
        super.mouseExited(with: event)
        copyButton.isHidden = true
    }

    private func showCopyButton(at point: NSPoint) {
        guard let (block, frame) = code(at: point) else { return copyButton.isHidden = true }
        copyButton.code = block.code
        copyButton.setFrameOrigin(NSPoint(x: frame.maxX - copyButton.frame.width - 6, y: frame.minY + 6))
        copyButton.isHidden = false
    }

    private func code(at point: NSPoint) -> (SempCodeBlock, NSRect)? {
        guard let textStorage, let layoutManager, let textContainer, textStorage.length > 0 else { return nil }
        var found: (SempCodeBlock, NSRect)?
        textStorage.enumerateAttribute(
            .paragraphStyle, in: NSRange(location: 0, length: textStorage.length)
        ) { value, range, stop in
            guard let block = (value as? NSParagraphStyle)?.textBlocks.last as? SempCodeBlock else { return }
            let glyphs = layoutManager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            let text = layoutManager.boundingRect(forGlyphRange: glyphs, in: textContainer)
            let padding = SempCodeBlock.padding
            let frame = NSRect(
                x: 0, y: text.minY - padding, width: bounds.width, height: text.height + padding * 2
            )
            guard frame.contains(point) else { return }
            found = (block, frame)
            stop.pointee = true
        }
        return found
    }
}

// MARK: - Editing
private extension NSMenuItem {

    /// Whether the item changes text, alone or in its submenu (Font, Spelling, Substitutions), which a message is not
    /// for.
    var editsText: Bool {
        let editing = [
            "cut:", "paste:", "orderFrontFontPanel:", "checkSpelling:", "orderFrontSubstitutionsPanel:",
            "uppercaseWord:"
        ]
        return ([self] + (submenu?.items ?? [])).contains { item in
            item.action.map { editing.contains(NSStringFromSelector($0)) } ?? false
        }
    }
}

/// Measures a text in a layout of its own: the one of a view on screen has the width of its frame, and changing it back
/// and forth for every width SwiftUI asks about leaves it half laid out.
@MainActor
private enum SempTextMeasure {

    static func size(of text: NSAttributedString, fitting width: CGFloat) -> CGSize {
        let storage = NSTextStorage(attributedString: text)
        let manager = NSLayoutManager()
        let container = NSTextContainer(size: CGSize(width: width, height: .greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        storage.addLayoutManager(manager)
        manager.addTextContainer(container)
        manager.ensureLayout(for: container)
        var right: CGFloat = 0
        manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { _, line, _, _, _ in
            right = max(right, line.maxX)
        }
        return CGSize(width: min(ceil(right), width), height: ceil(manager.usedRect(for: container).maxY))
    }
}

/// A menu item keeps an object; the action is a value.
private final class SempMenuAction {

    let action: SempTextAction

    init(_ action: SempTextAction) {
        self.action = action
    }
}

/// The button over a piece of code that copies it, with a check mark for a moment afterwards.
private final class SempCopyCodeButton: NSButton {

    // MARK: - Properties
    var code = "" {
        didSet { if code != oldValue { showsCopied = false } }
    }
    private var showsCopied = false {
        didSet { image = Self.image(showsCopied ? "checkmark" : "square.on.square") }
    }

    // MARK: - Init
    init() {
        super.init(frame: NSRect(x: 0, y: 0, width: 26, height: 24))
        isBordered = false
        wantsLayer = true
        layer?.cornerRadius = MacMetrics.Radius.small
        image = Self.image("square.on.square")
        contentTintColor = .secondaryLabelColor
        toolTip = String(localized: "semp.code.copy", bundle: .module)
        setAccessibilityLabel(toolTip)
        setAccessibilityIdentifier(MacSempIdentifiers.copyCode)
        target = self
        action = #selector(copyCode)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - NSView
    override func updateLayer() {
        layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        layer?.borderColor = NSColor.separatorColor.cgColor
        layer?.borderWidth = 1
    }

    override var wantsUpdateLayer: Bool { true }

    override func resetCursorRects() { addCursorRect(bounds, cursor: .arrow) }

    // MARK: - Private
    @objc
    private func copyCode() {
        SempPasteboard.copy(code)
        showsCopied = true
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.5))
            self?.showsCopied = false
        }
    }

    private static func image(_ symbol: String) -> NSImage? {
        NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
            .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 11, weight: .medium))
    }
}

/// The general pasteboard, for the copy buttons.
@MainActor
enum SempPasteboard {

    static func copy(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }
}
