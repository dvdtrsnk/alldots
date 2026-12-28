import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Changes an area of the projects for every project that holds it: its name, one of twelve colours, and an SF Symbol
/// or an emoji. A colour and an icon are saved when the panel is, with Return or the button.
struct AreaEditor: View {

    // MARK: - Dependencies
    let section: CollectionSection
    let send: (CollectionAction) -> Void
    let close: () -> Void

    // MARK: - State
    @State private var name: String
    /// Nil for an area that has no colour yet.
    @State private var colorHex: String?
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
        _colorHex = State(initialValue: section.color)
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
            } label: { Text("area.icon", bundle: .module) }
                .macSegments()
            if showsEmoji { emojis } else { symbols }
            HStack {
                Spacer()
                Button(action: close) { Text("delete.cancel", bundle: .module) }.macButton(.quiet)
                Button(action: save) { Text("collection.save", bundle: .module) }
                    .macButton(.primary)
                    .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier(MacCollectionsIdentifiers.areaSave)
            }
        }
        .padding(14)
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
                let isSelected = colorHex.map { swatch.hex.caseInsensitiveCompare($0) == .orderedSame } ?? false
                Button { colorHex = swatch.hex } label: {
                    Circle()
                        .fill(Color(macHex: swatch.hex) ?? .gray)
                        .frame(width: 17, height: 17)
                        .padding(2.5)
                        .overlay {
                            if isSelected {
                                Image(systemName: "checkmark").font(.system(size: 9, weight: .bold))
                                    .foregroundStyle(.white)
                            }
                        }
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
    static func edit(of section: CollectionSection, name: String, colorHex: String?, icon: String?)
        -> CollectionAction? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let label = (!trimmed.isEmpty && trimmed != section.label) ? trimmed : nil
        let color = colorHex.flatMap { hex in
            section.color.map { $0.caseInsensitiveCompare(hex) == .orderedSame } == true ? nil : hex
        }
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
