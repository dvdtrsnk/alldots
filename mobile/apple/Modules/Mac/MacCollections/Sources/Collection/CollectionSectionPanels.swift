import CoreKit
import DesignSystem
import MacKit
import SwiftUI

// MARK: - Panels
extension View {

    /// The popovers of a heading: the name of an item to add to its section, and the area it stands for.
    func sectionPanels(
        _ section: CollectionSection,
        state: CollectionState,
        panels: Binding<CollectionPanels>,
        page: CollectionPageActions
    ) -> some View {
        self
            .popover(isPresented: panels.isShown(\.adding, section.id), arrowEdge: .bottom) {
                NewItemPanel(databaseKey: state.header?.key, databaseName: section.title()) { name in
                    panels.wrappedValue.adding = nil
                    page.create(name, .section(section))
                }
            }
            .popover(isPresented: panels.isShown(\.editing, section.id), arrowEdge: .bottom) {
                AreaEditor(section: section, send: page.send) { panels.wrappedValue.editing = nil }
            }
    }
}

// MARK: - Bindings
private extension Binding where Value == CollectionPanels {

    @MainActor
    func isShown(_ panel: WritableKeyPath<CollectionPanels, String?>, _ id: String) -> Binding<Bool> {
        Binding<Bool>(
            get: { wrappedValue[keyPath: panel] == id },
            set: { if !$0, wrappedValue[keyPath: panel] == id { wrappedValue[keyPath: panel] = nil } }
        )
    }
}

/// Changes an area of the projects for every project that holds it: its name, one of twelve colours, and an SF Symbol
/// or an emoji. A colour and an icon are saved when the panel is, with Return or the button.
struct AreaEditor: View {

    // MARK: - Dependencies
    let section: CollectionSection
    let send: (CollectionAction) -> Void
    let close: () -> Void

    // MARK: - State
    @State private var name: String
    @State private var colorHex: String
    @State private var icon: String?
    @State private var showsEmoji: Bool
    @State private var emojiDraft = ""
    @FocusState private var isNameFocused: Bool

    // MARK: - Init
    init(section: CollectionSection, send: @escaping (CollectionAction) -> Void, close: @escaping () -> Void) {
        self.section = section
        self.send = send
        self.close = close
        _name = State(initialValue: section.label)
        _colorHex = State(initialValue: section.color ?? AreaStyle.defaultHex)
        _icon = State(initialValue: section.icon)
        _showsEmoji = State(initialValue: section.icon.map { !AreaStyle.isSymbol($0) } ?? false)
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                AreaIcon(icon: icon, color: tint, size: 34)
                TextField(text: $name) { Text("area.edit.name", bundle: .module) }
                    .textFieldStyle(.roundedBorder)
                    .focused($isNameFocused)
                    .macInitialFocus($isNameFocused)
                    .onSubmit(save)
                    .accessibilityIdentifier(MacCollectionsIdentifiers.areaName)
            }
            colors
            Divider()
            Picker(selection: $showsEmoji) {
                Text("area.icon.symbols", bundle: .module).tag(false)
                Text("area.icon.emoji", bundle: .module).tag(true)
            } label: { EmptyView() }
                .pickerStyle(.segmented)
                .labelsHidden()
            if showsEmoji { emojis } else { symbols }
            HStack {
                Spacer()
                Button(action: close) { Text("delete.cancel", bundle: .module) }.buttonStyle(.macQuiet)
                Button(action: save) { Text("collection.save", bundle: .module) }
                    .buttonStyle(.macPrimary)
                    .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier(MacCollectionsIdentifiers.areaSave)
            }
        }
        .font(MacTypography.body)
        .padding(14)
        .frame(width: 318)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.areaPanel)
        .popoverContent()
    }
}

// MARK: - Subviews
private extension AreaEditor {

    var tint: Color { Color(macHex: colorHex) ?? Theme.Colors.appAccent }

    var colors: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 12), spacing: 0) {
            ForEach(AreaStyle.swatches) { swatch in
                let isSelected = swatch.hex.caseInsensitiveCompare(colorHex) == .orderedSame
                Button { colorHex = swatch.hex } label: {
                    Circle()
                        .fill(Color(macHex: swatch.hex) ?? .gray)
                        .frame(width: 17, height: 17)
                        .padding(2.5)
                        .overlay { if isSelected { Circle().strokeBorder(.secondary, lineWidth: 1.5) } }
                }
                .buttonStyle(.plain)
                .help(Text(LocalizedStringKey("area.color." + swatch.key), bundle: .module))
                .accessibilityLabel(Text(LocalizedStringKey("area.color." + swatch.key), bundle: .module))
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityIdentifier(MacCollectionsIdentifiers.areaColorPrefix + swatch.key)
            }
        }
    }

    var symbols: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: 9), spacing: 2) {
            ForEach(AreaStyle.symbols, id: \.self) { symbol in
                IconCell(isSelected: icon == symbol, action: { icon = symbol }, content: {
                    Image(systemName: symbol).font(.system(size: 13, weight: .medium)).foregroundStyle(.secondary)
                })
                .help(Text(LocalizedStringKey("area.icon.symbol." + symbol), bundle: .module))
                .accessibilityLabel(Text(LocalizedStringKey("area.icon.symbol." + symbol), bundle: .module))
                .accessibilityIdentifier(MacCollectionsIdentifiers.areaIconPrefix + symbol)
            }
        }
    }

    var emojis: some View {
        VStack(spacing: 8) {
            TextField(text: $emojiDraft) { Text("area.icon.emojiField", bundle: .module) }
                .textFieldStyle(.roundedBorder)
                .onChange(of: emojiDraft) { _, text in
                    if let emoji = AreaStyle.firstEmoji(in: text) { icon = emoji }
                    if !text.isEmpty { emojiDraft = "" }
                }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: 9), spacing: 2) {
                ForEach(AreaStyle.emojis, id: \.self) { emoji in
                    IconCell(isSelected: icon == emoji, action: { icon = emoji }, content: {
                        Text(verbatim: emoji).font(.system(size: 16))
                    })
                    .accessibilityLabel(Text(verbatim: emoji))
                }
            }
        }
    }

    func save() {
        if let action = Self.edit(of: section, name: name, colorHex: colorHex, icon: icon) { send(action) }
        close()
    }
}

// MARK: - Edit
extension AreaEditor {

    /// The write of what the person changed: a name, a colour or an icon that differs; nil when nothing does.
    static func edit(of section: CollectionSection, name: String, colorHex: String, icon: String?)
        -> CollectionAction? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let label = (!trimmed.isEmpty && trimmed != section.label) ? trimmed : nil
        let held = section.color ?? AreaStyle.defaultHex
        let color = colorHex.caseInsensitiveCompare(held) == .orderedSame ? nil : colorHex
        let changedIcon = icon != section.icon ? icon : nil
        guard label != nil || color != nil || changedIcon != nil else { return nil }
        return .editSection(key: section.key, label: label, color: color, icon: changedIcon)
    }
}

private struct IconCell<Content: View>: View {

    let isSelected: Bool
    let action: () -> Void
    @ViewBuilder let content: Content

    var body: some View {
        Button(action: action) {
            content.frame(maxWidth: .infinity).frame(height: 28).macRow(isSelected: isSelected)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

/// "Move under…": the projects a project may be put under, each with the names above it, found by any of them, and
/// the top level for a project that lies under another.
struct MoveUnderPicker: View {

    // MARK: - Dependencies
    let picker: MovePicker
    let send: (CollectionAction) -> Void

    // MARK: - State
    @State private var query = ""
    @State private var current = 0

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            EditorSearchField(
                text: $query,
                prompt: Text(verbatim: heading),
                move: { current = min(max(current + $0, 0), max(picker.candidates.count - 1, 0)) },
                submit: { if picker.candidates.indices.contains(current) { move(picker.candidates[current]) } }
            )
            Divider()
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 1) {
                        if picker.canClearParent, query.isEmpty {
                            EditorRow(isCurrent: false, action: {
                                send(.tree(.clearParent(projectId: picker.projectId)))
                            }, content: {
                                Image(systemName: "arrow.up.to.line").foregroundStyle(.secondary).frame(width: 19)
                                Text("collection.tree.topLevel", bundle: .module)
                            })
                            .accessibilityIdentifier(MacCollectionsIdentifiers.moveTopLevel)
                        }
                        ForEach(Array(picker.candidates.enumerated()), id: \.element.id) { index, candidate in
                            row(candidate, isCurrent: index == current)
                        }
                        if picker.candidates.isEmpty {
                            Text("picker.empty", bundle: .module)
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 12)
                                .frame(height: 30)
                        }
                    }
                    .padding(.vertical, 5)
                }
                .frame(height: min(CGFloat(max(picker.candidates.count, 1)) * 36 + 44, 300))
                .onChange(of: current) { _, index in
                    if picker.candidates.indices.contains(index) { proxy.scrollTo(picker.candidates[index].id) }
                }
            }
        }
        .font(MacTypography.body)
        .frame(width: 330)
        .onChange(of: query) { _, text in
            current = 0
            send(.tree(.searchMovePicker(text)))
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.movePicker)
        .popoverContent()
    }
}

// MARK: - Subviews
private extension MoveUnderPicker {

    var heading: String {
        String(
            format: String(localized: "collection.tree.moveUnder.title", bundle: .module),
            locale: .current,
            picker.title
        )
    }

    func row(_ candidate: MoveCandidate, isCurrent: Bool) -> some View {
        EditorRow(isCurrent: isCurrent, action: { move(candidate) }, content: {
            ItemBadge(title: candidate.title, tint: Theme.Colors.appAccent, isRound: true, size: 19)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: candidate.title).lineLimit(1)
                if candidate.path.count > 1 {
                    Text(verbatim: ProjectPath.text(candidate.path.dropLast()))
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
        })
        .help(ProjectPath.text(candidate.path))
        .accessibilityIdentifier(MacCollectionsIdentifiers.moveCandidatePrefix + candidate.id)
    }

    func move(_ candidate: MoveCandidate) {
        send(.tree(.move(projectId: picker.projectId, parentId: candidate.id)))
    }
}
