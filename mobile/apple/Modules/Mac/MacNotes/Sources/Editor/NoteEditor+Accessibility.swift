import AppKit
import CoreKit

/// A button that is drawn in the note and has no view of its own: a box, an arrow or a subpage.
final class NoteMarkerElement: NSAccessibilityElement {

    // MARK: - Properties
    private let press: @MainActor () -> Void

    // MARK: - Init
    init(role: NSAccessibility.Role, identifier: String, label: String, press: @escaping @MainActor () -> Void) {
        self.press = press
        super.init()
        setAccessibilityRole(role)
        setAccessibilityIdentifier(identifier)
        setAccessibilityLabel(label)
    }

    // MARK: - NSAccessibilityElement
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
        rows.rows.enumerated().flatMap { index, row -> [NSAccessibilityElement] in
            let block = row.block
            var elements: [NSAccessibilityElement] = []
            if NoteOutline.folds(block) {
                let isOpen = !isFolded(block.id)
                let element = NoteMarkerElement(
                    role: .disclosureTriangle,
                    identifier: MacNotesIdentifiers.fold(index),
                    label: String(localized: isOpen ? "notes.toggle.close" : "notes.toggle.open", bundle: .module)
                ) { [weak self] in self?.toggleFold(block.id) }
                element.setAccessibilityValue(isOpen ? 1 : 0)
                elements.append(framed(element, index))
            } else if block.type == .todo {
                let element = NoteMarkerElement(
                    role: .checkBox, identifier: MacNotesIdentifiers.box(index), label: block.text
                ) { [weak self] in self?.send(.blocks(.toggleDone(blockId: block.id))) }
                element.setAccessibilityValue(block.done ? 1 : 0)
                elements.append(framed(element, index))
            } else if block.type == .page {
                let element = NoteMarkerElement(
                    role: .link, identifier: MacNotesIdentifiers.page(index), label: block.text
                ) { [weak self] in self?.openPage(block) }
                elements.append(framed(element, index, isWide: true))
            }
            if row.showsEmptyHint {
                elements.append(framed(NoteMarkerElement(
                    role: .button,
                    identifier: MacNotesIdentifiers.emptyToggle(index),
                    label: String(localized: "notes.toggle.empty", bundle: .module)
                ) { [weak self] in self?.send(.typing(.addChild(blockId: block.id))) }, index, isHint: true))
            }
            return elements
        }
    }

    private func framed(
        _ element: NoteMarkerElement, _ index: Int, isWide: Bool = false, isHint: Bool = false
    ) -> NoteMarkerElement {
        let row = textView.rowRect(index)
        let block = rows.rows[index].block
        let baseline = textView.baseline(index)
        var rect = NSRect(
            x: textView.gutter + CGFloat(block.indent) * style.step,
            y: baseline - 16 * style.scale,
            width: isWide ? row.width - textView.gutter : style.markerWidth(block),
            height: 20 * style.scale
        )
        if isHint {
            rect = NSRect(
                x: textView.gutter + style.textIndent(block), y: row.maxY - style.hintHeight,
                width: row.width - textView.gutter - style.textIndent(block), height: style.hintHeight
            )
        }
        element.setAccessibilityParent(container)
        element.setAccessibilityFrame(textView.window?.convertToScreen(textView.convert(rect, to: nil)) ?? .zero)
        return element
    }
}
