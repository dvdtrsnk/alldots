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
