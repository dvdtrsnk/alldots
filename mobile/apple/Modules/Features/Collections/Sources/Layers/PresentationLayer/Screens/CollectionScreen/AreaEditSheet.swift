import CoreKit
import DesignSystem
import SwiftUI

/// The sheet that changes an area of the projects, laid out as the reminders' list sheet is: the area's mark and its
/// name on top, twelve colours, then an emoji and the symbols to choose from. The checkmark sends only what changed to
/// every project that holds the area; the cross leaves it as it was.
struct AreaEditSheet: View {

    // MARK: - Dependencies
    let section: CollectionSection
    let send: (CollectionAction) -> Void
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - State
    @State private var name: String
    @State private var colorHex: String
    @State private var icon: String?
    @State private var emojiDraft = ""
    @State private var isPickingEmoji: Bool
    @FocusState private var isTypingEmoji: Bool

    // MARK: - Init
    init(section: CollectionSection, send: @escaping (CollectionAction) -> Void) {
        self.section = section
        self.send = send
        _name = State(initialValue: section.label)
        _colorHex = State(initialValue: section.color ?? AreaStyle.defaultHex)
        _icon = State(initialValue: section.icon)
        let isEmoji = section.icon.map { !AreaStyle.isSymbol($0) } ?? false
        _isPickingEmoji = State(initialValue: isEmoji)
    }

    // MARK: - Body
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: Theme.Spacing.medium) {
                    previewCard
                    colorCard
                    iconCard
                }
                .padding(.horizontal, Theme.Spacing.medium)
                .padding(.vertical, Theme.Spacing.small)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.Colors.groupedBackground)
            .navigationTitle(Text("area.edit.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .close) { dismiss() }
                        .accessibilityIdentifier(CollectionsIdentifiers.areaCancel)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(role: .confirm) { save() }
                        .disabled(trimmedName.isEmpty)
                        .accessibilityIdentifier(CollectionsIdentifiers.areaDone)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(CollectionsIdentifiers.areaSheet)
    }
}

// MARK: - Subviews
private extension AreaEditSheet {

    var tint: Color { Color(hex: colorHex) ?? Theme.Colors.accent }

    var cardShape: RoundedRectangle {
        RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous)
    }

    var previewCard: some View {
        VStack(spacing: Theme.Spacing.medium) {
            AreaIcon(icon: icon, color: tint, size: 110)
            TextField(text: $name) { Text("area.edit.name", bundle: .module) }
                .multilineTextAlignment(.center)
                .font(.title2.weight(.bold))
                .foregroundStyle(tint)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .padding(.vertical, Theme.Spacing.medium)
                .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .accessibilityIdentifier(CollectionsIdentifiers.areaName)
        }
        .padding(Theme.Spacing.medium)
        .frame(maxWidth: .infinity)
        .background(Theme.Colors.card, in: cardShape)
    }

    var colorCard: some View {
        LazyVGrid(columns: Self.columns, spacing: Theme.Spacing.small) {
            ForEach(AreaStyle.swatches) { swatch in
                Button { colorHex = swatch.hex } label: {
                    Circle()
                        .fill(Color(hex: swatch.hex) ?? .gray)
                        .frame(width: 46, height: 46)
                        .padding(4)
                        .overlay {
                            if isSelected(swatch) {
                                Circle().strokeBorder(Color.secondary.opacity(0.5), lineWidth: 3)
                            }
                        }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(LocalizedStringKey("area.color." + swatch.key), bundle: .module))
                .accessibilityAddTraits(isSelected(swatch) ? .isSelected : [])
                .accessibilityIdentifier(CollectionsIdentifiers.areaColorPrefix + swatch.key)
            }
        }
        .padding(Theme.Spacing.medium)
        .background(Theme.Colors.card, in: cardShape)
    }

    var iconCard: some View {
        VStack(spacing: Theme.Spacing.medium) {
            LazyVGrid(columns: Self.columns, spacing: Theme.Spacing.small) {
                emojiCell
                ForEach(AreaStyle.symbols, id: \.self) { symbol in
                    symbolCell(symbol)
                }
            }
            if isPickingEmoji { emojiPicker }
        }
        .padding(Theme.Spacing.medium)
        .background(Theme.Colors.card, in: cardShape)
    }

    /// The first cell opens the emoji choice; it shows the emoji picked, else a smiley, as the system sheet does.
    var emojiCell: some View {
        let isEmoji = icon.map { !AreaStyle.isSymbol($0) } ?? false
        let isActive = isEmoji || isPickingEmoji
        return Button {
            isPickingEmoji.toggle()
            if isPickingEmoji { isTypingEmoji = false }
        } label: {
            ZStack {
                Circle().fill(isActive ? Color.blue.opacity(0.12) : Color(.secondarySystemFill))
                if let icon, isEmoji {
                    Text(verbatim: icon).font(.title2)
                } else {
                    Image(systemName: "face.smiling")
                        .font(.title2)
                        .foregroundStyle(Color.blue)
                }
            }
            .frame(width: 46, height: 46)
            .padding(4)
            .overlay {
                if isActive { Circle().strokeBorder(Color.secondary.opacity(0.5), lineWidth: 3) }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("area.icon.emoji", bundle: .module))
        .accessibilityIdentifier(CollectionsIdentifiers.areaEmojiButton)
    }

    func symbolCell(_ symbol: String) -> some View {
        let selected = icon == symbol
        return Button { icon = symbol } label: {
            ZStack {
                Circle().fill(Color(.secondarySystemFill))
                Image(systemName: symbol)
                    .font(.system(size: 21, weight: .semibold))
                    .foregroundStyle(Color(.darkGray))
            }
            .frame(width: 46, height: 46)
            .padding(4)
            .overlay {
                if selected { Circle().strokeBorder(Color.secondary.opacity(0.5), lineWidth: 3) }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(LocalizedStringKey("area.icon.symbol.\(symbol)"), bundle: .module))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(CollectionsIdentifiers.areaIconPrefix + symbol)
    }

    var emojiPicker: some View {
        VStack(spacing: Theme.Spacing.small) {
            TextField(text: $emojiDraft) { Text("area.icon.emojiField", bundle: .module) }
                .focused($isTypingEmoji)
                .multilineTextAlignment(.center)
                .padding(.vertical, Theme.Spacing.small)
                .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .onChange(of: emojiDraft) { _, text in
                    if let emoji = AreaStyle.firstEmoji(in: text) { icon = emoji }
                    if !text.isEmpty { emojiDraft = "" }
                }
                .accessibilityIdentifier(CollectionsIdentifiers.areaEmojiField)
            LazyVGrid(columns: Self.emojiColumns, spacing: Theme.Spacing.small) {
                ForEach(AreaStyle.emojis, id: \.self) { emoji in
                    Button { icon = emoji } label: { Text(verbatim: emoji).font(.title) }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(verbatim: emoji))
                }
            }
        }
    }
}

// MARK: - Methods
extension AreaEditSheet {

    static let columns = Array(repeating: GridItem(.flexible(), spacing: 0), count: 6)
    static let emojiColumns = Array(repeating: GridItem(.flexible(), spacing: 0), count: 6)

    var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    func isSelected(_ swatch: AreaStyle.Swatch) -> Bool {
        swatch.hex.caseInsensitiveCompare(colorHex) == .orderedSame
    }

    /// The write of what the person changed: a name that differs, a colour that differs, an icon that differs. It is
    /// nil when nothing did, so the checkmark then only closes the sheet.
    static func edit(
        of section: CollectionSection,
        name: String,
        colorHex: String,
        icon: String?
    ) -> CollectionAction? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let label = (!trimmed.isEmpty && trimmed != section.label) ? trimmed : nil
        let baseline = section.color ?? AreaStyle.defaultHex
        let color = colorHex.caseInsensitiveCompare(baseline) == .orderedSame ? nil : colorHex
        let changedIcon = icon != section.icon ? icon : nil
        guard label != nil || color != nil || changedIcon != nil else { return nil }
        return .editSection(key: section.key, label: label, color: color, icon: changedIcon)
    }

    func save() {
        if let action = Self.edit(of: section, name: name, colorHex: colorHex, icon: icon) { send(action) }
        dismiss()
    }
}

#Preview {
    AreaEditSheet(
        section: CollectionSection(
            kind: .option, key: "home", label: "Domov", color: "#EB4D3D", rows: [], icon: "house.fill"
        ),
        send: { _ in }
    )
}
