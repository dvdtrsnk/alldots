import CoreKit
import DesignSystem
import SwiftUI

/// The objects that can be mentioned for what is typed after `@`, above the composer.
struct SempMentionList: View {

    // MARK: - Dependencies
    let mention: SempMentionState
    let choose: (SempMentionSuggestion) -> Void
    let close: () -> Void

    // MARK: - State
    @State private var contentHeight: CGFloat = 0

    // MARK: - Body
    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                ForEach(mention.suggestions) { suggestion in row(suggestion) }
                if mention.suggestions.isEmpty { status }
            }
            .padding(.vertical, 6)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: min(contentHeight, 260))
        .overlay(alignment: .topTrailing) { closeButton }
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 22))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SempIdentifiers.mentions)
    }
}

// MARK: - Subviews
private extension SempMentionList {

    func row(_ suggestion: SempMentionSuggestion) -> some View {
        Button { choose(suggestion) } label: {
            HStack(spacing: 10) {
                Image(systemName: suggestion.kind.symbol)
                    .foregroundStyle(suggestion.kind.color)
                    .frame(width: 24)
                VStack(alignment: .leading, spacing: 1) {
                    Text(suggestion.title).font(.subheadline).lineLimit(1)
                    Text(subtitle(suggestion)).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.leading, 14)
            .padding(.trailing, 40)
            .padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(SempIdentifiers.mentionPrefix + suggestion.itemId)
    }

    func subtitle(_ suggestion: SempMentionSuggestion) -> String {
        let kind = suggestion.kind.name
        let line = kind.prefix(1).localizedUppercase + kind.dropFirst()
        return [line, suggestion.projectTitle].compactMap(\.self).joined(separator: " · ")
    }

    @ViewBuilder var status: some View {
        if mention.isLoading {
            ProgressView().padding(12)
        } else {
            Text(mention.isFailed ? "semp.mention.failed" : "semp.mention.empty", bundle: .module)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .padding(12)
        }
    }

    var closeButton: some View {
        Button(action: close) {
            Image(systemName: "xmark").imageScale(.small).foregroundStyle(.secondary).padding(10)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("semp.mention.close", bundle: .module))
    }
}

#Preview {
    SempMentionList(
        mention: SempMentionState(start: 0, query: "fa", isLoading: false, suggestions: [
            SempMentionSuggestion(itemId: "1", databaseId: "d", databaseKey: "tasks", kind: .task,
                                  title: "Odeslat fakturu", projectTitle: "Účetnictví")
        ]),
        choose: { _ in },
        close: {}
    )
    .padding()
}
