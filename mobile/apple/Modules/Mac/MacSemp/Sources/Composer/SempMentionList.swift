import CoreKit
import MacKit
import SwiftUI

/// The objects offered under the `@` being typed; the arrows move through them, Return and Tab take the one marked.
struct SempMentionList: View {

    // MARK: - Dependencies
    let mention: SempMentionState
    let selected: Int
    let choose: (SempMentionSuggestion) -> Void

    // MARK: - Body
    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 1) {
                    ForEach(Array(mention.suggestions.enumerated()), id: \.element.id) { index, suggestion in
                        row(suggestion, isSelected: index == selected).id(suggestion.id)
                    }
                }
                .padding(4)
            }
            .onChange(of: selected) {
                guard mention.suggestions.indices.contains(selected) else { return }
                proxy.scrollTo(mention.suggestions[selected].id)
            }
        }
        .frame(height: min(CGFloat(mention.suggestions.count) * Self.rowHeight + 8, 232))
        .macGlass(.bar, in: .rect(cornerRadius: MacMetrics.Radius.large))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("semp.mention.list", bundle: .module))
        .accessibilityIdentifier(MacSempIdentifiers.mentions)
    }

    // MARK: - Private
    private static let rowHeight: CGFloat = 29

    private func row(_ suggestion: SempMentionSuggestion, isSelected: Bool) -> some View {
        Button { choose(suggestion) } label: {
            HStack(spacing: 8) {
                Image(systemName: suggestion.kind.symbol)
                    .foregroundStyle(suggestion.kind.color)
                    .frame(width: 18)
                Text(verbatim: suggestion.title).lineLimit(1)
                Spacer(minLength: 8)
                if let project = suggestion.projectTitle {
                    Text(verbatim: project).font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .font(MacTypography.body)
            .padding(.horizontal, 9)
            .frame(height: Self.rowHeight - 1)
            .contentShape(.rect)
            .background(
                Color.primary.opacity(isSelected ? MacMetrics.Fill.selected : 0),
                in: .rect(cornerRadius: MacMetrics.Radius.small)
            )
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(MacSempIdentifiers.mentionPrefix + suggestion.itemId)
    }
}

/// In place of the list when the search did not answer, so it does not read as nothing matching.
struct SempMentionFailure: View {

    var body: some View {
        Text("semp.mention.failed", bundle: .module)
            .font(MacTypography.body)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .macGlass(.bar, in: .rect(cornerRadius: MacMetrics.Radius.large))
            .accessibilityIdentifier(MacSempIdentifiers.mentionsFailed)
    }
}
