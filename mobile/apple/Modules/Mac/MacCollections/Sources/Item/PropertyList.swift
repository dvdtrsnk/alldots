import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Which properties of an item its page lists at once, and which wait under "more": the empty ones nobody asks for
/// daily. What the page shows in another way (a cover, stars, notes, a pin) is in neither.
struct PropertyLayout: Equatable {

    // MARK: - Properties
    let primary: [FieldView]
    let more: [FieldView]
    static let notes = "notes"

    // MARK: - Init
    init(_ fields: [FieldView], databaseKey: String?) {
        let elsewhere = Self.shownElsewhere(databaseKey)
        let listed = fields.filter { !elsewhere.contains($0.propertyKey) && !Self.isOfCover($0) }
        let columns = listed.map { CollectionColumn($0) }
        let ordered = TableColumnPreferences().ordered(columns, databaseKey: databaseKey)
        let byKey = Dictionary(listed.map { ($0.propertyKey, $0) }) { first, _ in first }
        let shown = Set(ordered.filter { TableColumnPreferences().isShown($0, databaseKey: databaseKey) }.map(\.id))
        let fields = ordered.compactMap { byKey[$0.propertyKey] }
        primary = fields.filter { shown.contains($0.propertyKey) || $0.content != .empty }
        // The person of a project has no use for the switches a module keeps in it.
        more = databaseKey == DatabaseKey.projects
            ? []
            : fields.filter { !shown.contains($0.propertyKey) && $0.content == .empty }
    }

    private static func shownElsewhere(_ databaseKey: String?) -> Set<String> {
        switch databaseKey {
        case DatabaseKey.projects: ["pinned", "pinnedOrder", "agents", "systemActive"]
        case DatabaseKey.books, DatabaseKey.movies:
            ["status", "rating", "secondaryRating", "sourceUrl", notes, "name"]
        case DatabaseKey.files: ["file"]
        // The photo of a recipe is at the top of its page.
        default: ["photo"]
        }
    }

    /// What Semp keeps about where a cover came from.
    private static func isOfCover(_ field: FieldView) -> Bool {
        field.propertyKey.hasPrefix("cover")
    }
}

// MARK: - Columns
private extension CollectionColumn {

    init(_ field: FieldView) {
        self.init(
            propertyKey: field.propertyKey,
            name: field.name,
            kind: field.kind,
            isSystem: !field.editable && field.origin == nil
        )
    }
}

/// The properties of an item, a line each: its name and its value, edited with a click.
struct PropertyList: View {

    // MARK: - Dependencies
    let fields: PropertyLayout
    let all: [FieldView]
    @ObservedObject var store: ItemStore
    let edits: ItemEditQueue
    let isNarrow: Bool
    let commit: (ItemAction.Edit) -> Void

    // MARK: - State
    @State private var showsMore = false

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            ForEach(fields.primary) { row($0) }
            if showsMore { ForEach(fields.more) { row($0) } }
            if !fields.more.isEmpty {
                Button { withAnimation(MacMetrics.animation) { showsMore.toggle() } } label: {
                    HStack(spacing: 6) {
                        Image(systemName: showsMore ? "chevron.up" : "chevron.down")
                            .font(.system(size: 9, weight: .bold))
                        if showsMore {
                            Text("item.properties.less", bundle: .module)
                        } else {
                            Text("item.properties.more \(fields.more.count)", bundle: .module)
                        }
                    }
                }
                .buttonStyle(.macQuiet)
                .foregroundStyle(.tertiary)
                .accessibilityIdentifier(MacCollectionsIdentifiers.moreProperties)
            }
        }
    }

    private func row(_ field: FieldView) -> some View {
        PropertyRow(
            field: field,
            all: all,
            store: store,
            edits: edits,
            isNarrow: isNarrow,
            note: note(for: field),
            commit: commit
        )
    }

    /// A long-term project has no deadline, and its page says so instead of offering one.
    private func note(for field: FieldView) -> LocalizedStringKey? {
        guard store.state.project != nil, field.propertyKey == "date", field.content == .empty,
            case .choices(let status)? = all.first(where: { $0.propertyKey == "status" })?.content,
            status.first?.key == "longTerm"
        else { return nil }
        return "project.deadline.none"
    }
}

/// One property: its name with the symbol of its kind, and its value, which a click edits in place or in a popover.
struct PropertyRow: View {

    // MARK: - Dependencies
    let field: FieldView
    let all: [FieldView]
    @ObservedObject var store: ItemStore
    let edits: ItemEditQueue
    let isNarrow: Bool
    let note: LocalizedStringKey?
    let commit: (ItemAction.Edit) -> Void
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.openURL)
    private var openURL

    // MARK: - State
    @State private var isTyping = false
    @State private var isOpen = false
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 4) {
            label
            valueArea
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.fieldPrefix + field.propertyKey)
    }
}

// MARK: - Subviews
private extension PropertyRow {

    var label: some View {
        HStack(spacing: 7) {
            Image(systemName: field.kind.symbol).font(.system(size: 11.5)).frame(width: 15)
            Text(verbatim: field.name).lineLimit(1).truncationMode(.tail)
        }
        .font(MacTypography.body)
        .foregroundStyle(.secondary)
        .frame(width: isNarrow ? 126 : 158, height: 30, alignment: .leading)
        .help(field.name)
    }

    var valueArea: some View {
        Group {
            if isTyping {
                InlineTextEditor(
                    text: FieldDraft.text(of: field.content, format: FieldFormat()),
                    save: save
                ) { _ in isTyping = false }
                    .frame(height: 30)
            } else {
                HStack(alignment: .center, spacing: 6) {
                    value.padding(.vertical, 5)
                    Spacer(minLength: 0)
                    trailing
                }
                .padding(.horizontal, 8)
                .frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
                .background(
                    Color.primary.opacity(isActive ? MacMetrics.Fill.hover : 0),
                    in: .rect(cornerRadius: MacMetrics.Radius.small)
                )
                .contentShape(.rect)
                .onTapGesture(perform: edit)
            }
        }
        .onHover { isHovering = $0 }
        .popover(isPresented: $isOpen, arrowEdge: .bottom) {
            FieldEditor(field: field, fields: all, store: store, edits: edits, commit: commit) { isOpen = false }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: field.name))
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(.default, edit)
        .accessibilityIdentifier(MacCollectionsIdentifiers.valuePrefix + field.propertyKey)
    }

    var isActive: Bool { isOpen || (isHovering && canEdit) }

    var canEdit: Bool { field.editable || field.origin != nil }

    @ViewBuilder var value: some View {
        switch field.content {
        case .empty where field.kind == .checkbox: CheckMark(isOn: false)
        case .empty:
            Text(note ?? "field.empty", bundle: .module).font(MacTypography.body).foregroundStyle(.tertiary)
        case .targets(let targets):
            FlowLayout(spacing: 5) {
                ForEach(targets, id: \.id) { target in
                    TargetButton(target: target, propertyKey: field.propertyKey) {
                        navigator.follow(.item(id: target.id, databaseKey: target.databaseKey))
                    }
                }
            }
        case .text(let text) where field.kind == .longText && ContactLine.isContact(field.propertyKey):
            VStack(alignment: .leading, spacing: 3) {
                ForEach(Array(ContactLine.lines(of: text).enumerated()), id: \.offset) { _, line in
                    ContactLink(line: line, isMail: field.propertyKey == ContactLine.emails)
                }
            }
        case .blob:
            Button { store.send(.preview(.load(propertyKey: field.propertyKey))) } label: {
                FieldValueView(propertyKey: field.propertyKey, kind: field.kind, content: field.content)
            }
            .buttonStyle(.plain)
        case .number(let number) where field.propertyKey == RatingStars.propertyKey:
            RatingStars(rating: RatingStars.rating(of: number) ?? 0, size: 13) { rating in
                commit(.setNumber(propertyKey: field.propertyKey, number: rating.map(Double.init)))
            }
        case .text, .number, .flag, .day, .clock, .link, .choices:
            FieldValueView(propertyKey: field.propertyKey, kind: field.kind, content: field.content, isWrapping: true)
        }
    }

    @ViewBuilder var trailing: some View {
        if case .link(let text) = field.content, isHovering, let url = URL(string: text), url.isOpenable {
            Button { openURL(url) } label: { Image(systemName: "arrow.up.right.square") }
                .buttonStyle(.macIcon)
                .macHelp(Text("field.openLink", bundle: .module))
                .frame(height: 20)
        }
        if let origin = field.origin {
            Button { isOpen = true } label: { OriginMark(origin: origin).frame(width: 20, height: 20) }
                .buttonStyle(.plain)
                .accessibilityIdentifier(MacCollectionsIdentifiers.originPrefix + field.propertyKey)
        }
    }
}

// MARK: - Editing
private extension PropertyRow {

    func edit() {
        guard field.editable else {
            if field.origin != nil { isOpen = true }
            return
        }
        switch field.kind {
        case .checkbox:
            commit(.setFlag(propertyKey: field.propertyKey, isOn: field.content != .flag(true)))
        case .text, .number, .time, .url: isTyping = true
        case .longText, .select, .multiSelect, .date, .relation: isOpen = true
        case .file: break
        }
    }

    func save(_ text: String) {
        let edit = FieldDraft.edit(
            saving: text,
            propertyKey: field.propertyKey,
            kind: field.kind,
            content: field.content,
            format: FieldFormat()
        )
        edit.map(commit)
    }
}

/// A connected item as a label that opens it.
private struct TargetButton: View {

    let target: FieldTarget
    let propertyKey: String
    let open: () -> Void
    @State private var isHovering = false

    var body: some View {
        Button(action: open) { TargetPill(target: target, propertyKey: propertyKey, isHovering: isHovering) }
            .buttonStyle(.plain)
            .pointerStyle(.link)
            .onHover { isHovering = $0 }
            .help(target.title)
            .accessibilityIdentifier(MacCollectionsIdentifiers.targetPrefix + target.id)
    }
}

/// The lines of a person's addresses and numbers, one each.
enum ContactLine {

    static let emails = "emails"
    static let phones = "phones"

    static func isContact(_ propertyKey: String) -> Bool { propertyKey == emails || propertyKey == phones }

    static func lines(of text: String) -> [String] {
        text.split { $0.isNewline || $0 == "," || $0 == ";" }
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
    }

    /// The address that writes to or calls `line`; nil when it holds neither.
    static func url(of line: String, isMail: Bool) -> URL? {
        if isMail {
            let address = line.split { $0.isWhitespace || "<>()".contains($0) }.first { $0.contains("@") }
            return address.flatMap { URL(string: "mailto:" + $0) }
        }
        let digits = line.filter { $0.isNumber || $0 == "+" }
        return digits.count < 3 ? nil : URL(string: "tel:" + digits)
    }
}

private struct ContactLink: View {

    let line: String
    let isMail: Bool

    var body: some View {
        if let url = ContactLine.url(of: line, isMail: isMail) {
            Link(destination: url) { Text(verbatim: line).font(MacTypography.body) }
                .foregroundStyle(Theme.Colors.appAccent)
                .pointerStyle(.link)
        } else {
            Text(verbatim: line).font(MacTypography.body)
        }
    }
}
