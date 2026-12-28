import CoreKit
import MacKit
import SwiftUI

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
            values(namesNothing: false).macSegments(.regular)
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
                            if option.selected {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 9, weight: .bold))
                                    .foregroundStyle(.white)
                                    .accessibilityHidden(true)
                            }
                        }
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .macHelp(Text(verbatim: option.title(in: field.key)))
                .accessibilityAddTraits(option.selected ? .isSelected : [])
                .accessibilityIdentifier(MacInboxIdentifiers.optionPrefix + option.identity)
            }
        }
        .padding(.leading, -3)
        .frame(minHeight: MacMetrics.tallRowHeight)
    }
}
