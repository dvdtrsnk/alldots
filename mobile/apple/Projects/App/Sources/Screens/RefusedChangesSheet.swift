import CoreKit
import DesignSystem
import SwiftUI

/// The changes the server refused, each with what it was, why and what it did not replace, to send once more or to
/// discard. Everything it shows and does goes through the banner's view model, so a change retried or discarded leaves
/// the list as the state follows.
struct RefusedChangesSheet: View {

    // MARK: - Dependencies
    @ObservedObject var viewModel: SyncStatusViewModel
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Body
    var body: some View {
        NavigationStack {
            List(viewModel.state.refused) { change in
                row(change)
            }
            .navigationTitle(Text("sync.refused.title"))
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button { dismiss() } label: { Text("sync.refused.done") }
                        .accessibilityIdentifier(AppIdentifiers.syncRefusedDone)
                }
            }
            .onChange(of: viewModel.state.refused.isEmpty) { _, empty in
                if empty { dismiss() }
            }
        }
        .accessibilityIdentifier(AppIdentifiers.syncRefused)
    }
}

// MARK: - Subviews
private extension RefusedChangesSheet {

    func row(_ change: RefusedChange) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            Text(Self.title(of: change))
                .font(Theme.Typography.body)
            Text(Self.reason(of: change))
                .font(Theme.Typography.body)
                .foregroundStyle(Theme.Colors.secondaryText)
            if let text = change.text {
                Text(verbatim: Self.written(text))
                    .font(Theme.Typography.body)
                    .textSelection(.enabled)
            }
            ForEach(change.values.indices, id: \.self) { index in
                values(change.values[index])
            }
            HStack(spacing: Theme.Spacing.medium) {
                if change.canRetry {
                    Button { viewModel.retry(change.id) } label: { Text("sync.refused.retry") }
                        .accessibilityIdentifier(AppIdentifiers.syncRetry)
                }
                Button(role: .destructive) { viewModel.discard(change.id) } label: { Text("sync.refused.discard") }
                    .accessibilityIdentifier(AppIdentifiers.syncDiscard)
            }
            .buttonStyle(.borderless)
        }
        .padding(.vertical, Theme.Spacing.small)
        .accessibilityElement(children: .contain)
    }

    func values(_ value: RefusedValue) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            Text(verbatim: value.property)
            if let words = Self.words(of: value) {
                Text(verbatim: words.mine).lineLimit(3)
                Text(verbatim: words.theirs).lineLimit(3)
            }
        }
        .font(.caption)
        .foregroundStyle(Theme.Colors.secondaryText)
        .accessibilityElement(children: .combine)
    }

    /// What the item is called, after what the change did; only what it did when the device did not know the name.
    static func title(of change: RefusedChange) -> String {
        let kind = switch change.kind {
        case .created: String(localized: "sync.change.created")
        case .changed: String(localized: "sync.change.changed")
        case .deleted: String(localized: "sync.change.deleted")
        case .other: String(localized: "sync.change.other")
        }
        guard let title = change.title, !title.isEmpty else { return kind }
        return String(format: String(localized: "sync.change.titled"), locale: .current, kind, title)
    }

}

// MARK: - Words
extension RefusedChangesSheet {

    /// A text the person wrote, whole, as their change.
    static func written(_ text: String, bundle: Bundle = .main) -> String {
        String(format: String(localized: "sync.refused.mine", bundle: bundle), locale: .current, text)
    }

    /// What the change set and what is there instead; `nil` when the values have no words.
    static func words(of value: RefusedValue) -> (mine: String, theirs: String)? {
        guard let mine = value.mine, let theirs = value.theirs else { return nil }
        let nothing = String(localized: "sync.refused.nothing")
        return (
            String(
                format: String(localized: "sync.refused.mine"), locale: .current, mine.isEmpty ? nothing : mine
            ),
            String(
                format: String(localized: "sync.refused.theirs"), locale: .current, theirs.isEmpty ? nothing : theirs
            )
        )
    }

    /// Why the server refused the change, over the card of a captured item before the kind of the failure.
    static func reason(of change: RefusedChange) -> String {
        switch change.inboxItem {
        case .cardInSpace: return String(localized: "sync.reason.inboxCardInSpace")
        case .cardEnteringSpace: return String(localized: "sync.reason.inboxCardEnteringSpace")
        case nil: break
        }
        return switch change.reason {
        case .unavailable: String(localized: "sync.reason.unavailable")
        case .invalidData: String(localized: "sync.reason.invalidData")
        case .unauthorized: String(localized: "sync.reason.unauthorized")
        case .notFound: String(localized: "sync.reason.notFound")
        case .rejected: String(localized: "sync.reason.rejected")
        }
    }
}

// MARK: - Preview
#Preview("Refused changes") {
    RefusedChangesSheet(
        viewModel: SyncStatusViewModel(
            model: ScriptedSyncStatusScreenModel(
                state: SyncStatusState(
                    offline: false,
                    waiting: 0,
                    failed: 2,
                    refused: [
                        RefusedChange(
                            id: "w1",
                            title: "Call the bank",
                            kind: .changed,
                            reason: .rejected,
                            values: [
                                RefusedValue(property: "Date", mine: "24 Nov 2026 10:00", theirs: ""),
                                RefusedValue(property: "Repeat", mine: nil, theirs: nil)
                            ]
                        ),
                        RefusedChange(id: "w2", title: nil, kind: .deleted, reason: .notFound)
                    ]
                )
            )
        )
    )
}
