import CoreKit
import DesignSystem
import SwiftUI

/// One property of an item: its name, its value drawn and edited by its kind, and, when the value comes from another
/// item, the mark that says so. A change is sent to the shared ViewModel as soon as it is made.
struct FieldRowView: View {

    // MARK: - Dependencies
    let field: FieldView
    let fields: [FieldView]
    let format: FieldFormat
    let send: (ItemAction) -> Void

    // MARK: - State
    @State private var draft = ""
    /// The text the typing began over. One the person did not touch is not saved over a newer one.
    @State private var original = ""
    @State private var isPickingMembers = false
    @FocusState private var focused: Bool
    @Environment(\.memberPicker)
    private var memberPicker

    // MARK: - Body
    var body: some View {
        // A switch has no text baseline: it is centred on its row, as Settings draws one.
        HStack(alignment: field.kind == .checkbox ? .center : .firstTextBaseline, spacing: Theme.Spacing.medium) {
            Text(field.name).foregroundStyle(Theme.Colors.secondaryText).frame(minWidth: 84, alignment: .leading)
            Spacer(minLength: 0)
            value.frame(maxWidth: .infinity, alignment: .trailing)
            if let origin = field.origin {
                OriginBadge(
                    field: field,
                    origin: origin,
                    sourceName: field.sourceName(among: fields),
                    send: send,
                    change: { send(.picker(.open(propertyKey: field.propertyKey))) }
                )
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(CollectionsIdentifiers.fieldPrefix + field.propertyKey)
        .onAppear { show(field.content) }
        .onChange(of: field.content) { _, content in
            if !focused { show(content) }
        }
        .onChange(of: focused) { _, isFocused in
            if isFocused { original = draft } else { commitText() }
        }
        .onDisappear(perform: commitText)
        .holdsScreen(focused || isPickingMembers)
        .preference(key: RowSheetShownKey.self, value: isPickingMembers)
        .sheet(isPresented: $isPickingMembers) {
            let opened = FieldRowView.memberIds(of: field.content)
            memberPicker(opened) { picked in
                send(.edit(.setMembers(propertyKey: field.propertyKey, userIds: picked, shown: opened)))
            }
        }
    }
}

// MARK: - Sheets of the rows
/// Whether a row of the item shows a sheet of its own, such as the member picker or the popover of an origin, which
/// the screen counts among its sheets.
struct RowSheetShownKey: PreferenceKey {

    static let defaultValue = false

    static func reduce(value: inout Bool, nextValue: () -> Bool) {
        value = value || nextValue()
    }
}

// MARK: - Value
private extension FieldRowView {

    @ViewBuilder var value: some View {
        if field.editable {
            editor
        } else {
            readOnly
        }
    }

    @ViewBuilder var editor: some View {
        switch field.kind {
        case .text, .url: textField
        case .longText: textField.lineLimit(1...6)
        case .number: textField.multilineTextAlignment(.trailing)
        case .select, .multiSelect: choiceMenu
        case .date: dateEditor
        case .time: timeEditor
        case .checkbox: toggle
        case .relation: RelationValueView(field: field, send: send)
        case .file: readOnly
        case .member: memberEditor
        }
    }

    var readOnly: some View {
        Group {
            switch field.content {
            case .targets(let targets):
                TargetChips(targets: targets) {
                    send(.navigate(.openTarget(id: $0.id, databaseKey: $0.databaseKey)))
                }
            case .blob: FileValueView(field: field, format: format, send: send)
            case .choices(let options): choicePills(options)
            case .members(let members): memberNames(members)
            default: Text(format.text(for: field.content) ?? "").multilineTextAlignment(.trailing)
            }
        }
    }
}

// MARK: - Members
private extension FieldRowView {

    /// The members' names; empty says so.
    @ViewBuilder
    func memberNames(_ members: [MemberView]) -> some View {
        if members.isEmpty {
            Text("field.empty", bundle: .module)
                .foregroundStyle(Theme.Colors.secondaryText)
                .multilineTextAlignment(.trailing)
        } else {
            Text(format.memberNames(members)).multilineTextAlignment(.trailing)
        }
    }

    /// A member property the person may change opens the member picker; one they may not is plain text.
    @ViewBuilder var memberEditor: some View {
        let members = FieldRowView.members(of: field.content)
        if FieldRowView.canPickMembers(field: field) {
            Button { isPickingMembers = true } label: {
                memberNames(members).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(CollectionsIdentifiers.memberPickerButtonPrefix + field.propertyKey)
        } else {
            memberNames(members)
        }
    }
}

// MARK: - Editors
private extension FieldRowView {

    var textField: some View {
        TextField(text: $draft, axis: field.kind == .longText ? .vertical : .horizontal) {
            Text("field.empty", bundle: .module)
        }
        .multilineTextAlignment(.trailing)
        .textInput(field.kind == .url ? .url : .plain)
        .focused($focused)
        .onSubmit { focused = false }
    }

    /// Sends the draft when the person changed it and it differs from the stored value; one they did not touch or that
    /// is not a number reverts to the stored value.
    func commitText() {
        if draft != original, let edit = FieldRowView.edit(saving: draft, over: original, into: field, format: format) {
            original = draft
            send(.edit(edit))
        } else {
            show(field.content)
        }
    }

    func show(_ content: FieldContent) {
        draft = FieldRowView.draft(of: content, format: format)
        original = draft
    }

    var choiceMenu: some View {
        Menu {
            if field.kind == .select {
                Button { send(.edit(.setChoices(propertyKey: field.propertyKey, keys: []))) } label: {
                    Text("field.none", bundle: .module)
                }
            }
            ForEach(field.options, id: \.key) { option in
                Button { choose(option) } label: {
                    if selectedKeys.contains(option.key) {
                        Label(option.label, systemImage: "checkmark")
                    } else {
                        Text(option.label)
                    }
                }
            }
        } label: {
            if case .choices(let options) = field.content, !options.isEmpty {
                choicePills(options)
            } else {
                Text("field.empty", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
            }
        }
    }

    var selectedKeys: Set<String> {
        if case .choices(let options) = field.content { Set(options.map(\.key)) } else { [] }
    }

    func choose(_ option: FieldOption) {
        var keys = selectedKeys
        if field.kind == .multiSelect {
            if keys.contains(option.key) { keys.remove(option.key) } else { keys.insert(option.key) }
            let ordered = field.options.map(\.key).filter(keys.contains)
            send(.edit(.setChoices(propertyKey: field.propertyKey, keys: ordered)))
        } else {
            send(.edit(.setChoices(propertyKey: field.propertyKey, keys: [option.key])))
        }
    }

    func choicePills(_ options: [FieldOption]) -> some View {
        HStack(spacing: 4) {
            ForEach(options, id: \.key) { StatusPill(option: $0) }
        }
    }

    @ViewBuilder var dateEditor: some View {
        if case .day(let iso) = field.content, let date = format.date(fromISO: iso) {
            HStack {
                DatePicker(selection: dateBinding(date), displayedComponents: .date) { EmptyView() }.labelsHidden()
                clearButton
            }
        } else {
            Button { send(.edit(.setText(propertyKey: field.propertyKey, text: format.iso(from: Date())))) } label: {
                Text("field.addDate", bundle: .module)
            }
        }
    }

    func dateBinding(_ current: Date) -> Binding<Date> {
        Binding(
            get: { current },
            set: { send(.edit(.setText(propertyKey: field.propertyKey, text: format.iso(from: $0)))) }
        )
    }

    @ViewBuilder var timeEditor: some View {
        if case .clock(let time) = field.content {
            HStack {
                Text(format.time(time))
                clearButton
            }
        } else {
            Text("field.empty", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
        }
    }

    var clearButton: some View {
        Button { send(.edit(.setText(propertyKey: field.propertyKey, text: ""))) } label: {
            Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.Colors.secondaryText)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("field.clear", bundle: .module))
    }

    var toggle: some View {
        Toggle(isOn: Binding(
            get: { if case .flag(let isOn) = field.content { isOn } else { false } },
            set: { send(.edit(.setFlag(propertyKey: field.propertyKey, isOn: $0))) }
        )) { EmptyView() }
        .labelsHidden()
        .accessibilityLabel(Text(field.name))
    }

    /// The text a field starts editing from.
    static func draft(of content: FieldContent, format: FieldFormat) -> String {
        switch content {
        case .text(let text), .link(let text): text
        case .number(let number): format.draft(for: number)
        default: ""
        }
    }
}

// MARK: - Members lookup
extension FieldRowView {

    /// Whether `field` is a member property the person may change, so its value opens the member picker.
    static func canPickMembers(field: FieldView) -> Bool {
        field.kind == .member && field.editable
    }

    /// The members a field holds; none for a field of any other content.
    static func members(of content: FieldContent) -> [MemberView] {
        if case .members(let members) = content { members } else { [] }
    }

    /// The user ids of the members a field holds, which the member picker starts with.
    static func memberIds(of content: FieldContent) -> [String] {
        members(of: content).map(\.userId)
    }
}

// MARK: - Commit
extension FieldRowView {

    /// The edit that saves `draft` as the value of `field`; nil when it equals the stored value or is not a number.
    /// An empty number draft clears the value. The edit names `original`, the text the typing began over, when the
    /// stored value is another by now.
    static func edit(
        saving draft: String,
        over original: String? = nil,
        into field: FieldView,
        format: FieldFormat
    ) -> ItemAction.Edit? {
        let stored = FieldRowView.draft(of: field.content, format: format)
        guard draft != stored else { return nil }
        let shown = original == stored ? nil : original
        guard field.kind == .number else {
            return .setText(propertyKey: field.propertyKey, text: draft, shown: shown)
        }
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return .setNumber(propertyKey: field.propertyKey, number: nil, shown: shown) }
        guard let number = Double(trimmed.replacingOccurrences(of: ",", with: ".")), number.isFinite else { return nil }
        return .setNumber(propertyKey: field.propertyKey, number: number, shown: shown)
    }
}
