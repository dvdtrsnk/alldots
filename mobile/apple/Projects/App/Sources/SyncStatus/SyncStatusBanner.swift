import CoreKit
import DesignSystem
import SwiftUI

/// The banner above the tabs of a signed-in scene: that the scene is offline, with how many changes wait to be sent,
/// and how many changes the server refused, until they are dismissed; the line of the refused changes opens them, each
/// to send once more or to discard. It shows nothing while the scene is online and no change was refused. It is a
/// `TopBanner`: it comes down from the top of the screen and goes back up, and refused changes alone can be swiped
/// away.
struct SyncStatusBanner: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: SyncStatusViewModel

    // MARK: - State
    /// The lines shown, kept while the banner leaves so that what goes is what was there.
    @State private var lines: [SyncStatusLine] = []
    @State private var isPresented = false
    /// Whether the refused changes are open.
    @State private var showsRefused = false

    // MARK: - Init
    /// `viewModel` runs once per banner, when SwiftUI creates the state object.
    init(viewModel: @autoclosure @escaping () -> SyncStatusViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        TopBanner(
            isPresented: isPresented,
            // Offline goes by itself when the scene is back online; only refused changes can be sent away.
            isSwipeable: isPresented && lines.allSatisfy { if case .failed = $0 { true } else { false } },
            plain: AnyShapeStyle(.bar),
            onDismiss: { viewModel.dismissFailures() },
            onGone: { lines = [] },
            content: { _ in
                VStack(spacing: 0) {
                    ForEach(lines, id: \.slot) { line in
                        row(line).transition(.opacity)
                    }
                }
            }
        )
        .onChange(of: SyncStatusLine.lines(for: viewModel.state), initial: true) { _, new in
            if new.isEmpty {
                isPresented = false
            } else {
                withAnimation(TopBanner<EmptyView>.slide) { lines = new }
                isPresented = true
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AppIdentifiers.syncStatus)
        .sheet(isPresented: $showsRefused) { RefusedChangesSheet(viewModel: viewModel) }
        .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension SyncStatusBanner {

    @ViewBuilder
    func row(_ line: SyncStatusLine) -> some View {
        switch line {
        case .offline(let waiting):
            Label {
                Text(Self.offlineText(waiting: waiting))
            } icon: {
                Image(systemName: "wifi.slash")
            }
            .font(Theme.Typography.body)
            .foregroundStyle(Theme.Colors.secondaryText)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.vertical, Theme.Spacing.small)
            .accessibilityIdentifier(AppIdentifiers.syncOffline)
        case .failed(let count):
            HStack(spacing: Theme.Spacing.small) {
                Button { showsRefused = true } label: {
                    Label {
                        Text(Self.failedText(count: count))
                    } icon: {
                        Image(systemName: "exclamationmark.triangle")
                    }
                }
                .buttonStyle(.plain)
                .foregroundStyle(Theme.Colors.destructive)
                .accessibilityIdentifier(AppIdentifiers.syncShowRefused)
                Spacer(minLength: 0)
                Button { viewModel.dismissFailures() } label: { Text("sync.dismiss") }
                    .accessibilityIdentifier(AppIdentifiers.syncDismiss)
            }
            .font(Theme.Typography.body)
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.vertical, Theme.Spacing.small)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(AppIdentifiers.syncFailed)
        }
    }

    static func offlineText(waiting: Int) -> String {
        if waiting == 0 {
            String(localized: "sync.offline.saved")
        } else {
            String(format: String(localized: "sync.offline.waiting"), locale: .current, waiting)
        }
    }

    static func failedText(count: Int) -> String {
        String(format: String(localized: "sync.failed"), locale: .current, count)
    }
}

// MARK: - Identity
private extension SyncStatusLine {

    /// The place of the line in the banner: a line whose count changes stays the same line.
    var slot: Int {
        switch self {
        case .offline: 0
        case .failed: 1
        }
    }
}

// MARK: - Preview
#Preview("Offline with changes waiting") {
    SyncStatusBanner(
        viewModel: SyncStatusViewModel(
            model: ScriptedSyncStatusScreenModel(state: SyncStatusState(offline: true, waiting: 3, failed: 2))
        )
    )
}

#Preview("Offline") {
    SyncStatusBanner(
        viewModel: SyncStatusViewModel(
            model: ScriptedSyncStatusScreenModel(state: SyncStatusState(offline: true, waiting: 0, failed: 0))
        )
    )
}
