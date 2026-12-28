import AppKit
import MacKit
import SwiftUI

/// The popover under selected text or a link that sets, changes or removes its address.
@MainActor
final class NoteLinkEditor: NSObject {

    // MARK: - State
    private unowned let editor: NoteEditor
    private var popover: NSPopover?

    var isOpen: Bool { popover != nil }

    /// Whether there is a caret or a selection of text to link.
    var canEdit: Bool {
        guard editor.isFocused, !editor.state.readOnly, let carets = editor.selectedCarets else { return false }
        return editor.rows.rows.contains { $0.block.id == carets.start.blockId && $0.block.type != .page }
    }

    // MARK: - Init
    init(editor: NoteEditor) {
        self.editor = editor
    }

    // MARK: - Methods
    func close() {
        popover?.close()
    }

    func open() {
        guard canEdit, popover == nil else { return }
        let view = editor.textView
        let range = view.selectedRange()
        let address = range.length > 0 ? editor.selectedFormat.link : editor.format(at: range.location).run.link
        let popover = NSPopover()
        popover.behavior = .transient
        popover.delegate = self
        let form = NSHostingController(rootView: NoteLinkForm(
            address: address ?? "",
            isExisting: address != nil,
            onSave: { [weak self] in self?.save($0) }
        ))
        // The popover is placed by its size before the form is laid out.
        popover.contentSize = form.sizeThatFits(in: NSSize(width: 600, height: 100))
        popover.contentViewController = form
        self.popover = popover
        editor.formatBar.hide()
        let start = view.caretRect(at: range.location)
        let end = view.caretRect(at: range.upperBound)
        let anchor = abs(start.midY - end.midY) < 2 ? start.union(end) : end
        popover.show(relativeTo: anchor.insetBy(dx: -1, dy: 0), of: view, preferredEdge: .maxY)
    }

    /// Links the selection to `address`, or takes its link away with nil.
    func save(_ address: String?) {
        let stretches = editor.selectedStretches
        if stretches.isEmpty, let caret = editor.selectedCarets?.start {
            let (id, offset) = (caret.blockId, caret.offset)
            editor.send(.typing(.setLink(blockId: id, start: offset, end: offset, address: address)))
        } else {
            editor.send(stretches.map { block, range in
                .typing(.setLink(blockId: block.id, start: range.lowerBound, end: range.upperBound, address: address))
            })
        }
        popover?.close()
    }
}

// MARK: - NSPopoverDelegate
extension NoteLinkEditor: NSPopoverDelegate {

    func popoverDidClose(_ notification: Notification) {
        popover = nil
        // A click that closed the popover may have put the caret elsewhere already.
        if let window = editor.textView.window, window.firstResponder === window {
            window.makeFirstResponder(editor.textView)
        }
        editor.formatBar.update()
    }
}

private struct NoteLinkForm: View {

    // MARK: - Dependencies
    @State var address: String
    let isExisting: Bool
    let onSave: (String?) -> Void
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        HStack(spacing: 8) {
            TextField(text: $address, prompt: Text(verbatim: "https://")) {
                Text("notes.link.address", bundle: .module)
            }
            .textFieldStyle(.roundedBorder)
            .frame(width: 260)
            .focused($isFocused)
            .onSubmit(save)
            .accessibilityIdentifier(MacNotesIdentifiers.linkAddress)
            if isExisting {
                Button { onSave(nil) } label: { Text("notes.link.remove", bundle: .module) }
                    .macButton(.second())
                    .accessibilityIdentifier(MacNotesIdentifiers.linkRemove)
            }
            Button(action: save) { Text("notes.link.save", bundle: .module) }
                .macButton(.primary)
                .disabled(trimmed.isEmpty)
                .accessibilityIdentifier(MacNotesIdentifiers.linkSave)
        }
        .font(MacTypography.body)
        .padding(10)
        .fixedSize()
        .onAppear { isFocused = true }
    }

    private var trimmed: String { address.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func save() {
        if !trimmed.isEmpty { onSave(trimmed) }
    }
}
