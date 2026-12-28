import CoreKit
import DesignSystem
import SwiftUI

/// How the work Semp handed off to a space ended: where it ran, what it answered or why it failed, and the way to its
/// run. A person who no longer has the space reads the same without the way to the run.
struct SempHandoffView: View {

    // MARK: - Dependencies
    let card: SempHandoffCard
    let openRun: () -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            if let place = card.place {
                Label(place, systemImage: "person.2").font(.caption).foregroundStyle(.secondary)
            }
            if let result = card.result, !result.isEmpty { SempMarkdownText(text: result).webLinksOnly() }
            if let reason = card.failureReason {
                Text(reason).font(.footnote).foregroundStyle(.secondary)
            }
            footer
        }
        .padding(Theme.Spacing.medium)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Colors.card, in: RoundedRectangle(cornerRadius: 20))
    }
}

// MARK: - Subviews
private extension SempHandoffView {

    var header: some View {
        Label {
            Text(card.title)
        } icon: {
            Image(systemName: symbol).foregroundStyle(color)
        }
        .font(.headline)
    }

    @ViewBuilder var footer: some View {
        if card.canOpenRun {
            Button(action: openRun) { Text("semp.handoff.openRun", bundle: .module) }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .accessibilityIdentifier(SempIdentifiers.handoffRunPrefix + card.runId)
        } else {
            Text("semp.handoff.spaceGone", bundle: .module).font(.caption).foregroundStyle(.secondary)
        }
    }

    var symbol: String {
        switch card.state {
        case .done: "checkmark.circle.fill"
        case .failed: "exclamationmark.triangle.fill"
        }
    }

    var color: Color {
        switch card.state {
        case .done: Theme.Colors.sempSuccess
        case .failed: Theme.Colors.destructive
        }
    }
}

// MARK: - Preview
#Preview {
    VStack(spacing: 16) {
        SempHandoffView(
            card: SempHandoffCard(
                state: .done,
                spaceId: "s1",
                spaceName: "Domácnost",
                projectName: "Dovolená",
                runId: "r1",
                result: "Hotovo:\n- **3** úkoly"
            ),
            openRun: {}
        )
        SempHandoffView(
            card: SempHandoffCard(
                state: .failed,
                spaceId: "s2",
                spaceName: "Tábor",
                projectName: nil,
                runId: "r2",
                errorCode: "budgetExceeded",
                canOpenRun: false
            ),
            openRun: {}
        )
    }
    .padding()
}
