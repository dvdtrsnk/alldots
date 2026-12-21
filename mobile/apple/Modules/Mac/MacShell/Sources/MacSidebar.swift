import MacKit
import SwiftUI

/// The pages of the app at the leading edge of the window.
struct MacSidebar: View {

    // MARK: - Dependencies
    @ObservedObject var window: MacWindowModel

    private static let rows: [MacDestination] = [
        .inbox, .journal(), .calendar(), .mail(), .tasks(), .allProjects, .habits, .sleep(), .recordings, .semp(),
        .trash, .settings()
    ]

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack {
                Spacer()
                Button { window.goBack() } label: { Image(systemName: "chevron.left") }
                    .disabled(!window.canGoBack)
                Button { window.goForward() } label: { Image(systemName: "chevron.right") }
                    .disabled(!window.canGoForward)
            }
            .buttonStyle(.macIcon)
            .frame(height: MacMetrics.tabStripHeight)
            ForEach(Self.rows, id: \.self) { row in
                Button {
                    window.open(row, MacDisposition.requested ?? .current)
                } label: {
                    HStack(spacing: MacMetrics.Spacing.small) {
                        MacPageIconView(row.kindIcon)
                        Text(verbatim: row.kindTitle).font(MacTypography.body)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, MacMetrics.Spacing.small)
                    .frame(height: MacMetrics.rowHeight)
                    .macRow(isSelected: window.current.context.destination == row)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(MacShellIdentifiers.sidebarRowPrefix + row.kindIcon.symbol)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, MacMetrics.Spacing.small)
        .background(.ultraThinMaterial)
    }
}
