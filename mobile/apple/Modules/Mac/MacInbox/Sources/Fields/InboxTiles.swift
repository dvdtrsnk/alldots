import CoreKit
import DesignSystem
import MacKit
import SwiftUI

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
