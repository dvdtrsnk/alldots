import CoreKit
import MacKit
import SwiftUI

/// Whether the app is offline and the changes that are not on the server: how many wait, and the ones the server
/// refused, each with what it did not replace, to send once more or to discard. It shows nothing while everything is
/// in order.
struct MacSyncStatusRow: View {

    // MARK: - Dependencies
    @ObservedObject var store: ScreenStore<SyncStatusState, SyncStatusAction, Never>
    @State private var showsRefused = false
    /// Whether changes wait longer than the moment every change takes.
    @State private var showsWaiting = false

    // MARK: - Body
    var body: some View {
        VStack(spacing: 1) {
            if store.state.offline {
                line("wifi.slash", offline).foregroundStyle(.secondary)
                    .accessibilityIdentifier(MacShellIdentifiers.syncOffline)
            } else if showsWaiting {
                line("arrow.up.circle", String(localized: "sync.waiting \(store.state.waiting)", bundle: .module))
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier(MacShellIdentifiers.syncWaiting)
            }
            if store.state.failed > 0 {
                Button { showsRefused = true } label: {
                    line("exclamationmark.triangle", failed).foregroundStyle(.red).macRow(isSelected: showsRefused)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(MacShellIdentifiers.syncFailed)
                .macPopover(isPresented: $showsRefused, edge: .trailing, width: 340) { refused }
            }
        }
        .animation(MacMetrics.animation, value: store.state)
        .task(id: store.state.waiting > 0) {
            showsWaiting = false
            guard store.state.waiting > 0, (try? await Task.sleep(for: .seconds(2))) != nil else { return }
            showsWaiting = true
        }
        .onChange(of: store.state.failed) { _, failed in if failed == 0 { showsRefused = false } }
    }
}

// MARK: - Subviews
private extension MacSyncStatusRow {

    func line(_ symbol: String, _ text: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: symbol).font(.system(size: 12)).frame(width: 18)
            Text(verbatim: text).font(MacTypography.caption).lineLimit(2)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 7)
        .frame(minHeight: MacMetrics.rowHeight)
        .help(text)
    }

    var refused: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("sync.refused.title", bundle: .module).font(MacTypography.bodyStrong)
                Spacer()
                Button { store.send(.dismissFailures) } label: { Text("sync.dismiss", bundle: .module) }
                    .macButton(.quiet)
                    .accessibilityIdentifier(MacShellIdentifiers.syncDismiss)
            }
            .padding(12)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(store.state.refused) { change in
                        row(change)
                        Divider().padding(.leading, 12)
                    }
                }
            }
            .frame(maxHeight: 320)
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    func row(_ change: RefusedChange) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: Self.title(of: change)).fixedSize(horizontal: false, vertical: true)
            Text(verbatim: Self.reason(of: change)).font(MacTypography.caption).foregroundStyle(.secondary)
            if let text = change.text {
                Text(verbatim: Self.written(text))
                    .font(MacTypography.caption)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(change.values.indices, id: \.self) { index in
                values(change.values[index])
            }
            HStack(spacing: 8) {
                if change.canRetry {
                    Button { store.send(.retry(change.id)) } label: { Text("sync.refused.retry", bundle: .module) }
                }
                Button(role: .destructive) { store.send(.discard(change.id)) } label: {
                    Text("sync.refused.discard", bundle: .module)
                }
            }
            .controlSize(.small)
            .padding(.top, 2)
        }
        .padding(12)
    }

    func values(_ value: RefusedValue) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(verbatim: value.property)
            if let words = Self.words(of: value) {
                Text(verbatim: words.mine).lineLimit(3).help(words.mine)
                Text(verbatim: words.theirs).lineLimit(3).help(words.theirs)
            }
        }
        .font(MacTypography.caption)
        .foregroundStyle(.secondary)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Words
extension MacSyncStatusRow {

    private var offline: String {
        store.state.waiting == 0
            ? String(localized: "sync.offline.saved", bundle: .module)
            : String(localized: "sync.offline.waiting \(store.state.waiting)", bundle: .module)
    }

    private var failed: String { String(localized: "sync.failed \(store.state.failed)", bundle: .module) }

    /// What the item is called, after what the change did; only what it did when the device did not know the name.
    static func title(of change: RefusedChange) -> String {
        let kind = switch change.kind {
        case .created: String(localized: "sync.change.created", bundle: .module)
        case .changed: String(localized: "sync.change.changed", bundle: .module)
        case .deleted: String(localized: "sync.change.deleted", bundle: .module)
        case .other: String(localized: "sync.change.other", bundle: .module)
        }
        guard let title = change.title, !title.isEmpty else { return kind }
        return String(
            format: String(localized: "sync.change.titled", bundle: .module), locale: .current, kind, title
        )
    }

    /// A text the person wrote, whole, as their change.
    static func written(_ text: String, bundle: Bundle = .module) -> String {
        String(format: String(localized: "sync.refused.mine", bundle: bundle), locale: .current, text)
    }

    /// What the change set and what is there instead; `nil` when the values have no words.
    static func words(of value: RefusedValue) -> (mine: String, theirs: String)? {
        guard let mine = value.mine, let theirs = value.theirs else { return nil }
        let nothing = String(localized: "sync.refused.nothing", bundle: .module)
        return (
            String(
                format: String(localized: "sync.refused.mine", bundle: .module),
                locale: .current,
                mine.isEmpty ? nothing : mine
            ),
            String(
                format: String(localized: "sync.refused.theirs", bundle: .module),
                locale: .current,
                theirs.isEmpty ? nothing : theirs
            )
        )
    }

    /// Why the server refused the change; for a captured item, what its card in a space keeps from happening.
    static func reason(of change: RefusedChange) -> String {
        switch change.inboxItem {
        case .cardInSpace: return String(localized: "sync.reason.inboxCardInSpace", bundle: .module)
        case .cardEnteringSpace: return String(localized: "sync.reason.inboxCardEnteringSpace", bundle: .module)
        case nil: break
        }
        return switch change.reason {
        case .unavailable: String(localized: "sync.reason.unavailable", bundle: .module)
        case .invalidData: String(localized: "sync.reason.invalidData", bundle: .module)
        case .unauthorized: String(localized: "sync.reason.unauthorized", bundle: .module)
        case .notFound: String(localized: "sync.reason.notFound", bundle: .module)
        case .rejected: String(localized: "sync.reason.rejected", bundle: .module)
        }
    }
}
