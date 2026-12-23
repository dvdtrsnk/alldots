import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A list of choices of which exactly one is picked: the event a recording belongs to, the person a speaker is.
struct InboxChoiceList: View {

    // MARK: - Dependencies
    let field: InboxField
    let pick: (String?) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            if field.options.isEmpty {
                Text("inbox.choice.none", bundle: .module)
                    .font(MacTypography.body)
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 6)
                    .padding(.leading, 8)
            }
            ForEach(field.options, id: \.identity) { option in
                Button { pick(option.id) } label: { row(option) }
                    .buttonStyle(.plain)
                    .disabled(option.disabled)
                    .accessibilityAddTraits(option.selected ? .isSelected : [])
                    .accessibilityIdentifier(MacInboxIdentifiers.optionPrefix + option.identity)
            }
        }
        .padding(.horizontal, -8)
    }

    // MARK: - Private
    private func row(_ option: InboxChoice) -> some View {
        HStack(spacing: 10) {
            Image(systemName: option.selected ? "largecircle.fill.circle" : "circle")
                .font(.system(size: 14))
                .foregroundStyle(option.selected ? AnyShapeStyle(Theme.Colors.appAccent) : AnyShapeStyle(.tertiary))
                .accessibilityHidden(true)
            if !option.none { InboxAvatar(choice: option, size: 26) }
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: option.title(in: field.key)).font(.system(size: 13.5)).lineLimit(2)
                if let detail = option.detail {
                    Text(verbatim: detail).font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            if option.suggested {
                Label { Text("inbox.suggested", bundle: .module) } icon: { Image(systemName: "sparkles") }
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 8)
        .frame(minHeight: 40)
        .macRow(isSelected: option.selected)
    }
}

/// The types a capture can become, as tiles with the number key that picks each; or, for the file of a file card, the
/// name of the file.
struct InboxTiles: View {

    // MARK: - Dependencies
    let field: InboxField
    let pick: (String?) -> Void

    // MARK: - Body
    var body: some View {
        if field.options.isEmpty {
            InboxFieldRow(field: field) {
                Text(verbatim: field.selected.first?.label ?? "")
                    .font(.system(size: 13.5))
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        } else {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 172), spacing: 8)], spacing: 8) {
                ForEach(Array(field.options.enumerated()), id: \.element.identity) { index, option in
                    tile(option, number: index + 1)
                }
            }
            .padding(.top, 2)
        }
    }

    // MARK: - Private
    private func tile(_ option: InboxChoice, number: Int) -> some View {
        Button { pick(option.id) } label: {
            HStack(spacing: 9) {
                Text(verbatim: option.initials ?? "").font(.system(size: 18))
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: option.label).font(MacTypography.bodyStrong).lineLimit(1)
                    if let hint = option.hint {
                        Text(verbatim: hint).font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
                if number <= 9 {
                    Text(verbatim: "\(number)")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(.tertiary)
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 11)
            .frame(height: 46)
            .background(
                option.selected ? Theme.Colors.appAccent.opacity(0.12) : Color.primary.opacity(0.035),
                in: .rect(cornerRadius: MacMetrics.Radius.medium)
            )
            .macRow(radius: MacMetrics.Radius.medium)
            .overlay {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                    .strokeBorder(
                        option.selected ? Theme.Colors.appAccent : MacColors.separator,
                        lineWidth: option.selected ? 1.5 : 1
                    )
            }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(option.selected ? .isSelected : [])
        .accessibilityIdentifier(MacInboxIdentifiers.optionPrefix + option.identity)
    }
}

/// The small controls: a switch, a few values in segments, a few colors, or a sentence that explains.
struct InboxSwitchRow: View {

    // MARK: - Dependencies
    let cardId: String
    let field: InboxField
    let send: (InboxAction) -> Void

    // MARK: - Body
    var body: some View {
        switch field.type {
        case .info:
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Image(systemName: "info.circle").accessibilityHidden(true)
                Text(verbatim: field.info ?? field.title).fixedSize(horizontal: false, vertical: true)
            }
            .font(MacTypography.caption)
            .foregroundStyle(.secondary)
            .padding(.vertical, 6)
        case .toggle:
            InboxFieldRow(field: field) {
                Toggle(isOn: Binding(
                    get: { field.flag },
                    set: { send(.setFlag(cardId: cardId, key: field.key, value: $0)) }
                )) { Text(verbatim: field.title) }
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                    .labelsHidden()
                    .frame(minHeight: MacMetrics.tallRowHeight)
            }
        case .color: InboxFieldRow(field: field) { colors }
        case .text, .area, .date, .datetime, .select, .multi, .seg, .secret, .choice, .tile:
            InboxFieldRow(field: field) { segments }
        }
    }
}

// MARK: - Subviews
private extension InboxSwitchRow {

    /// The segments, or a menu where they do not fit beside the label.
    var segments: some View {
        ViewThatFits(in: .horizontal) {
            values(namesNothing: false).pickerStyle(.segmented)
            // A menu without a value would be blank.
            values(namesNothing: !field.options.contains(where: \.selected)).pickerStyle(.menu)
        }
        .frame(minHeight: MacMetrics.tallRowHeight)
    }

    func values(namesNothing: Bool) -> some View {
        Picker(selection: Binding(
            get: { field.options.first(where: \.selected)?.id },
            set: { send(.pick(cardId: cardId, key: field.key, choiceId: $0)) }
        )) {
            if namesNothing { Text("inbox.pick", bundle: .module).tag(String?.none) }
            ForEach(field.options, id: \.identity) { option in
                Text(verbatim: option.title(in: field.key)).tag(option.id)
            }
        } label: {
            Text(verbatim: field.title)
        }
        .labelsHidden()
        .fixedSize()
    }

    var colors: some View {
        HStack(spacing: 8) {
            if field.options.isEmpty, let color = Color(macHex: field.text) {
                Circle().fill(color).frame(width: 18, height: 18).padding(3)
            }
            ForEach(field.options, id: \.identity) { option in
                Button { send(.pick(cardId: cardId, key: field.key, choiceId: option.id)) } label: {
                    Circle()
                        .fill(Color(macHex: option.color) ?? .gray)
                        .frame(width: 18, height: 18)
                        .padding(3)
                        .overlay {
                            if option.selected { Circle().strokeBorder(Color.primary.opacity(0.7), lineWidth: 1.5) }
                        }
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .help(option.title(in: field.key))
                .accessibilityLabel(Text(verbatim: option.title(in: field.key)))
                .accessibilityAddTraits(option.selected ? .isSelected : [])
                .accessibilityIdentifier(MacInboxIdentifiers.optionPrefix + option.identity)
            }
        }
        .padding(.leading, -3)
        .frame(minHeight: MacMetrics.tallRowHeight)
    }
}
