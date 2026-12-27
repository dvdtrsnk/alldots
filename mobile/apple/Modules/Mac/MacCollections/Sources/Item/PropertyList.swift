import CoreKit
import MacKit
import SwiftUI

/// The properties of an item, a line each: its name and its value, edited with a click.
struct PropertyList: View {

    // MARK: - Dependencies
    let fields: PropertyLayout
    let all: [FieldView]
    @ObservedObject var store: ItemStore
    let isNarrow: Bool
    var spaceId: String? = nil
    var readOnly = false
    var isShared = false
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
                .macButton(.quiet)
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
            isNarrow: isNarrow,
            note: note(for: field),
            tenant: spaceId,
            mayEdit: MacCollections.mayEdit(field.propertyKey, readOnly: readOnly, isShared: isShared),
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
    let isNarrow: Bool
    let note: LocalizedStringKey?
    var tenant: String? = nil
    var mayEdit = true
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
                    label: field.name,
                    text: FieldDraft.text(of: field.content, format: FieldFormat()),
                    save: { save($0, over: $1) },
                    end: { _ in isTyping = false }
                )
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
                .focusable(canEdit, interactions: .activate)
                .onKeyPress(keys: [.return, .space]) { _ in
                    edit()
                    return .handled
                }
                .contextMenu {
                    if let link { Button { openURL(link) } label: { Text("field.openLink", bundle: .module) } }
                }
            }
        }
        .onHover { isHovering = $0 }
        .macPopover(isPresented: $isOpen, width: FieldEditor.width(for: field.kind)) {
            FieldEditor(field: field, fields: all, store: store, save: commit, commit: commit, tenant: tenant) {
                isOpen = false
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: field.name))
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(.default, edit)
        .accessibilityIdentifier(MacCollectionsIdentifiers.valuePrefix + field.propertyKey)
    }

    /// The address of a link that can be opened.
    var link: URL? {
        guard case .link(let text) = field.content, let url = URL(string: text), url.isOpenable else { return nil }
        return url
    }

    var isActive: Bool { isOpen || (isHovering && canEdit) }

    var canEdit: Bool { mayEdit && (field.editable || field.origin != nil) }

    @ViewBuilder var value: some View {
        switch field.content {
        case .empty where field.kind == .checkbox: CheckMark(isOn: false)
        case .empty:
            Text(note ?? "field.empty", bundle: .module).font(MacTypography.body).foregroundStyle(.tertiary)
        case .targets(let targets):
            FlowLayout(spacing: 5) {
                ForEach(targets, id: \.id) { target in
                    TargetButton(target: target, propertyKey: field.propertyKey) {
                        navigator.follow(target.destination(in: tenant, of: field.propertyKey))
                    }
                }
            }
        case .blob:
            Button { store.send(.preview(.load(propertyKey: field.propertyKey))) } label: {
                FieldValueView(propertyKey: field.propertyKey, kind: field.kind, content: field.content)
            }
            .buttonStyle(.plain)
        case .number(let number) where field.propertyKey == RatingStars.propertyKey:
            RatingStars(
                rating: RatingStars.rating(of: number) ?? 0,
                size: 13,
                change: field.editable && mayEdit
                    ? { commit(.setNumber(propertyKey: field.propertyKey, number: $0.map(Double.init))) }
                    : nil
            )
        case .text(let text):
            if field.kind == .longText, let lines = ContactLines.read(propertyKey: field.propertyKey, text: text) {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                        ContactLink(line: line, isMail: field.propertyKey == ContactLine.emails)
                    }
                }
            } else {
                plainValue
            }
        case .number, .flag, .day, .clock, .link, .choices, .members: plainValue
        }
    }

    var plainValue: some View {
        FieldValueView(propertyKey: field.propertyKey, kind: field.kind, content: field.content, isWrapping: true)
    }

    @ViewBuilder var trailing: some View {
        if isHovering, let link {
            Button { openURL(link) } label: { Image(systemName: "arrow.up.right.square") }
                .macButton(.rowIcon)
                .macHelp(Text("field.openLink", bundle: .module))
                .frame(height: 20)
        }
        if mayEdit, let origin = field.origin {
            Button { isOpen = true } label: { OriginMark(origin: origin).frame(width: 20, height: 20) }
                .buttonStyle(.plain)
                .macHelp(origin.meaning)
                .accessibilityIdentifier(MacCollectionsIdentifiers.originPrefix + field.propertyKey)
        }
    }
}

// MARK: - Editing
private extension PropertyRow {

    func edit() {
        guard mayEdit else { return }
        guard field.editable else {
            if field.origin != nil { isOpen = true }
            return
        }
        switch field.kind {
        case .checkbox:
            commit(.setFlag(propertyKey: field.propertyKey, isOn: field.content != .flag(true)))
        case .text, .number, .time, .url: isTyping = true
        case .longText, .select, .multiSelect, .date, .relation: isOpen = true
        case .file, .member: break
        }
    }

    func save(_ text: String, over original: String) {
        let edit = FieldDraft.edit(
            saving: text,
            over: original,
            propertyKey: field.propertyKey,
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

    var body: some View {
        Button(action: open) {
            TargetPill(target: target, propertyKey: propertyKey).macRow(radius: MacMetrics.Radius.medium)
        }
        .buttonStyle(.plain)
        .pointerStyle(.link)
        .help(target.title)
        .accessibilityIdentifier(MacCollectionsIdentifiers.targetPrefix + target.id)
    }
}
