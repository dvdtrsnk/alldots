import AppKit

/// A button that is drawn in the note and has no view of its own: a box, an arrow or a subpage.
final class NoteMarkerElement: NSAccessibilityElement {

    // MARK: - Properties
    private let press: @MainActor () -> Void
    /// What the button is called now: the text of its block changes under it.
    private let label: @MainActor () -> String
    /// Where the button is on the screen now.
    var place: (@MainActor () -> NSRect)?

    // MARK: - Init
    init(
        role: NSAccessibility.Role,
        identifier: String,
        label: @escaping @MainActor () -> String,
        press: @escaping @MainActor () -> Void
    ) {
        self.label = label
        self.press = press
        super.init()
        setAccessibilityRole(role)
        setAccessibilityIdentifier(identifier)
        setAccessibilityEnabled(true)
    }

    // MARK: - NSAccessibilityElement
    override func accessibilityLabel() -> String? {
        let label = label
        return MainActor.assumeIsolated { label() }
    }

    override func accessibilityFrame() -> NSRect {
        let place = place
        return MainActor.assumeIsolated { place?() ?? .zero }
    }

    override func accessibilityPerformPress() -> Bool {
        let press = press
        MainActor.assumeIsolated { press() }
        return true
    }
}

// MARK: - Accessibility
extension NoteEditor {

    /// The boxes, arrows and subpages of the note.
    func accessibilityMarkers() -> [NSAccessibilityElement] {
        guard markerElements.isEmpty else { return markerElements }
        markerElements = rows.rows.enumerated().flatMap { index, row -> [NSAccessibilityElement] in
            let block = row.block
            var elements: [NSAccessibilityElement] = []
            if row.folds {
                let isOpen = !isFolded(block.id)
                let element = NoteMarkerElement(
                    role: .disclosureTriangle,
                    identifier: MacNotesIdentifiers.fold(index),
                    label: { String(localized: isOpen ? "notes.toggle.close" : "notes.toggle.open", bundle: .module) },
                    press: { [weak self] in self?.toggleFold(block.id) }
                )
                element.setAccessibilityValue(isOpen ? 1 : 0)
                elements.append(framed(element, index))
            } else if block.type == .todo {
                let element = NoteMarkerElement(
                    role: .checkBox,
                    identifier: MacNotesIdentifiers.box(index),
                    label: text(of: index),
                    press: { [weak self] in
                        guard self?.state.readOnly == false else { return }
                        self?.send(.blocks(.toggleDone(blockId: block.id)))
                    }
                )
                element.setAccessibilityValue(block.done ? 1 : 0)
                elements.append(framed(element, index))
            } else if block.type == .page {
                let element = NoteMarkerElement(
                    role: .link,
                    identifier: MacNotesIdentifiers.page(index),
                    label: text(of: index),
                    press: { [weak self] in self?.openPage(block) }
                )
                elements.append(framed(element, index, isWide: true))
            }
            if row.showsEmptyHint, !state.readOnly {
                elements.append(framed(NoteMarkerElement(
                    role: .button,
                    identifier: MacNotesIdentifiers.emptyToggle(index),
                    label: { String(localized: "notes.toggle.empty", bundle: .module) },
                    press: { [weak self] in self?.send(.typing(.addChild(blockId: block.id))) }
                ), index, isHint: true))
            }
            return elements
        }
        return markerElements
    }

    private func text(of index: Int) -> @MainActor () -> String {
        { [weak self] in
            guard let self, index < rows.count else { return "" }
            return rows.rows[index].block.text
        }
    }

    private func framed(
        _ element: NoteMarkerElement, _ index: Int, isWide: Bool = false, isHint: Bool = false
    ) -> NoteMarkerElement {
        element.setAccessibilityParent(textView)
        element.place = { [weak self] in
            guard let self, index < rows.count else { return .zero }
            let rect = markerRect(index, isWide: isWide, isHint: isHint)
            return textView.window?.convertToScreen(textView.convert(rect, to: nil)) ?? .zero
        }
        return element
    }

    private func markerRect(_ index: Int, isWide: Bool, isHint: Bool) -> NSRect {
        let row = textView.rowRect(index)
        let block = rows.rows[index].block
        if isHint {
            let left = textView.gutter + style.textIndent(block)
            return NSRect(
                x: left, y: row.maxY - style.hintHeight, width: row.width - left, height: style.hintHeight
            )
        }
        return NSRect(
            x: textView.gutter + CGFloat(block.indent) * style.step,
            y: textView.baseline(index) - 16 * style.scale,
            width: isWide ? row.width - textView.gutter : style.markerWidth(block),
            height: 20 * style.scale
        )
    }
}
