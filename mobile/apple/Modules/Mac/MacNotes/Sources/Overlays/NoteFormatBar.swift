import AppKit
import Combine
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The bar over selected text: its block type, bold, italic, underline, strike, code, colours, a link and taking the
/// formats off. What all of the selection has is shown as on.
@MainActor
final class NoteFormatBar: ObservableObject {

    enum Palette: Equatable {

        case text
        case highlight
    }

    // MARK: - Published Properties
    @Published private(set) var format = NoteSelectionFormat()
    @Published private(set) var kind: NoteBlockKind?
    @Published var palette: Palette? {
        didSet { DispatchQueue.main.async { [weak self] in self?.place() } }
    }

    // MARK: - State
    unowned let editor: NoteEditor
    /// Made when it shows and let go when it hides: its view holds this object.
    private var panel: NoteFloatingPanel?
    private var scrolling: AnyCancellable?
    private var isShown = false

    // MARK: - Init
    init(editor: NoteEditor) {
        self.editor = editor
    }

    // MARK: - Methods
    /// Shows the bar while some text is selected and the pointer is done selecting it.
    func update(isTracking: Bool = false) {
        guard editor.isFocused, editor.blockSelection == nil, !isTracking,
              editor.textView.window?.isKeyWindow == true else { return hide() }
        let stretches = editor.selectedStretches
        guard !stretches.isEmpty, !editor.linkEditor.isOpen, !editor.textView.hasMarkedText() else { return hide() }
        let format = editor.selectedFormat
        if format != self.format { self.format = format }
        let kinds = Set(stretches.map { NoteBlockKind(type: $0.block.type, toggle: $0.block.toggle) })
        let kind = kinds.count == 1 ? kinds.first : nil
        if kind != self.kind { self.kind = kind }
        isShown = true
        followScrolling()
        // The selection can still change in this turn of the run loop: a double click selects a word in two steps.
        DispatchQueue.main.async { [weak self] in self?.place() }
    }

    func hide() {
        guard isShown else { return }
        isShown = false
        scrolling = nil
        palette = nil
        dropPanel()
    }

    private func dropPanel() {
        panel?.hide()
        panel = nil
    }

    func showTypes() {
        guard let frame = panel?.frame else { return }
        editor.popUpTypes(at: NSPoint(x: frame.minX, y: frame.minY - 4))
    }

    private func place() {
        guard isShown else { return }
        let view = editor.textView
        let range = view.selectedRange()
        let start = view.caretRect(at: range.location)
        let end = view.caretRect(at: range.upperBound)
        guard view.visibleRect.intersects(start.union(end).insetBy(dx: -1, dy: 0)) else { return dropPanel() }
        let left = abs(start.midY - end.midY) < 2 ? start.minX : min(start.minX, end.minX)
        let top = max(start.minY, view.visibleRect.minY)
        let panel = panel ?? NoteFloatingPanel(NoteFormatBarView(bar: self))
        self.panel = panel
        panel.show(
            beside: NSRect(x: left - 8, y: top, width: 1, height: max(end.maxY - top, 1)), of: view, prefersAbove: true
        )
    }

    private func followScrolling() {
        guard scrolling == nil, let clip = editor.textView.enclosingScrollView?.contentView else { return }
        clip.postsBoundsChangedNotifications = true
        scrolling = NotificationCenter.default.publisher(for: NSView.boundsDidChangeNotification, object: clip)
            .sink { [weak self] _ in MainActor.assumeIsolated { self?.place() } }
    }
}

struct NoteFormatBarView: View {

    // MARK: - Dependencies
    @ObservedObject var bar: NoteFormatBar

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 1) { tools }
                .padding(4)
            if let palette = bar.palette {
                Divider()
                NotePaletteView(palette: palette, format: bar.format) { color in
                    switch palette {
                    case .text: bar.editor.setColor(color)
                    case .highlight: bar.editor.setHighlight(color)
                    }
                    bar.palette = nil
                }
            }
        }
        .fixedSize()
        .noteFloatingCard()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacNotesIdentifiers.formatBar)
    }
}

// MARK: - Subviews
private extension NoteFormatBarView {

    @ViewBuilder var tools: some View {
        Button { bar.showTypes() } label: {
            HStack(spacing: 4) {
                Text(verbatim: bar.kind?.title ?? String(localized: "notes.type.mixed", bundle: .module))
                    .font(MacTypography.body)
                Image(systemName: "chevron.down").font(.system(size: 8, weight: .semibold)).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 7)
            .frame(height: 26)
            .contentShape(.rect)
        }
        .buttonStyle(NoteToolStyle())
        .help(Text("notes.menu.turnInto", bundle: .module))
        .accessibilityIdentifier(MacNotesIdentifiers.format("type"))
        divider
        mark(.bold, "notes.format.bold", "bold", "⌘B")
        mark(.italic, "notes.format.italic", "italic", "⌘I")
        mark(.underline, "notes.format.underline", "underline", "⌘U")
        mark(.strike, "notes.format.strike", "strikethrough", "⇧⌘S")
        mark(.code, "notes.format.code", "chevron.left.forwardslash.chevron.right", "⌘E")
        divider
        tool("notes.format.color", "color", isOn: bar.palette == .text) { toggle(.text) } label: {
            Text(verbatim: "A")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(bar.format.color.map { Color(nsColor: $0.text) } ?? .primary)
                .overlay(alignment: .bottom) {
                    Capsule()
                        .fill(bar.format.color.map { Color(nsColor: $0.text) } ?? .primary)
                        .frame(height: 2)
                        .offset(y: 2)
                }
        }
        tool("notes.format.highlight", "highlight", isOn: bar.palette == .highlight || bar.format.highlight != nil) {
            toggle(.highlight)
        } label: {
            Image(systemName: "highlighter")
        }
        tool("notes.format.link", "link", shortcut: "⌘K", isOn: bar.format.link != nil) {
            bar.editor.linkEditor.open()
        } label: {
            Image(systemName: "link")
        }
        tool("notes.format.clear", "clear") { bar.editor.clearFormat() } label: { Image(systemName: "eraser") }
    }

    var divider: some View {
        Divider().frame(height: 18).padding(.horizontal, 3)
    }

    func toggle(_ palette: NoteFormatBar.Palette) {
        bar.palette = bar.palette == palette ? nil : palette
    }

    func mark(_ mark: NoteEditorMark, _ title: LocalizedStringKey, _ symbol: String, _ shortcut: String) -> some View {
        tool(title, "\(mark)", shortcut: shortcut, isOn: bar.format.marks.contains(mark)) {
            bar.editor.toggle(mark)
        } label: {
            Image(systemName: symbol)
        }
    }

    func tool(
        _ title: LocalizedStringKey,
        _ name: String,
        shortcut: String? = nil,
        isOn: Bool = false,
        action: @escaping () -> Void,
        @ViewBuilder label: () -> some View
    ) -> some View {
        Button(action: action) {
            label()
                .font(.system(size: 13, weight: .medium))
                .frame(width: 28, height: 26)
                .contentShape(.rect)
        }
        .buttonStyle(NoteToolStyle(isOn: isOn))
        .help(shortcut.map { Text("\(Text(title, bundle: .module)) \($0)") } ?? Text(title, bundle: .module))
        .accessibilityLabel(Text(title, bundle: .module))
        .accessibilityAddTraits(isOn ? .isSelected : [])
        .accessibilityIdentifier(MacNotesIdentifiers.format(name))
    }
}

/// A tool of the bar: a soft fill under the pointer, the accent while it is on.
private struct NoteToolStyle: ButtonStyle {

    var isOn = false

    func makeBody(configuration: Configuration) -> some View {
        NoteToolBody(isOn: isOn, isPressed: configuration.isPressed) { configuration.label }
    }
}

private struct NoteToolBody<Label: View>: View {

    let isOn: Bool
    let isPressed: Bool
    @ViewBuilder let label: Label
    @State private var isHovering = false

    var body: some View {
        label
            .foregroundStyle(isOn ? Theme.Colors.appAccent : .primary)
            .background(fill, in: .rect(cornerRadius: 5))
            .onHover { isHovering = $0 }
    }

    private var fill: Color {
        if isPressed { return .primary.opacity(MacMetrics.Fill.pressed) }
        if isOn { return Theme.Colors.appAccent.opacity(0.12) }
        return .primary.opacity(isHovering ? MacMetrics.Fill.hover + 0.02 : 0)
    }
}

/// The colours of text or of its highlight in one row, "none" first.
private struct NotePaletteView: View {

    // MARK: - Dependencies
    let palette: NoteFormatBar.Palette
    let format: NoteSelectionFormat
    let onPick: (NoteEditorColor?) -> Void

    // MARK: - Body
    var body: some View {
        HStack(spacing: 3) {
            swatch(nil)
            ForEach(NoteEditorColor.allCases, id: \.self) { swatch($0) }
        }
        .padding(7)
    }

    private func swatch(_ color: NoteEditorColor?) -> some View {
        let current = palette == .text ? format.color : format.highlight
        return Button { onPick(color) } label: {
            Text(verbatim: "A")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(palette == .text ? color.map { Color(nsColor: $0.text) } ?? .primary : .primary)
                .frame(width: 24, height: 24)
                .background(
                    palette == .highlight ? color.map { Color(nsColor: $0.highlight) } ?? .clear : .clear,
                    in: .rect(cornerRadius: 5)
                )
                .overlay {
                    RoundedRectangle(cornerRadius: 5)
                        .strokeBorder(current == color ? Theme.Colors.appAccent : Color.primary.opacity(0.15),
                                      lineWidth: current == color ? 1.5 : 0.5)
                }
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .help(color?.title ?? String(localized: "notes.color.none", bundle: .module))
        .accessibilityLabel(color?.title ?? String(localized: "notes.color.none", bundle: .module))
        .accessibilityIdentifier(MacNotesIdentifiers.format("color.\(color.map { "\($0)" } ?? "none")"))
    }
}
