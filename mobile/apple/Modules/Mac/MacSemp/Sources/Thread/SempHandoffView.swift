import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// How the work Semp handed off to a space ended: where it ran, and what it answered or why it failed. The Mac has no
/// page of a run of a space, so the card offers none.
struct SempHandoffView: View {

    // MARK: - Dependencies
    let card: SempHandoffCard

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: card.symbol).foregroundStyle(card.tint)
                Text(verbatim: card.title)
            }
            .font(MacTypography.bodyStrong)
            if let place = card.place {
                Label(place, systemImage: "person.2").font(MacTypography.caption).foregroundStyle(.secondary)
            }
            if let result = card.result, !result.isEmpty {
                SempMessageText(text: result, isMarkdown: true, actions: [copyAction(result)], opensOnlyWeb: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let reason = card.failureReason {
                Text(verbatim: reason).font(MacTypography.body).foregroundStyle(.secondary)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .sempCard(tint: card.tint)
    }

    private func copyAction(_ text: String) -> SempTextAction {
        SempTextAction(title: String(localized: "semp.reply.copy", bundle: .module)) { SempPasteboard.copy(text) }
    }
}

// MARK: - Copy
extension SempHandoffCard {

    /// Whether the handed-off work was finished or failed.
    var title: String {
        switch state {
        case .done: String(localized: "semp.handoff.done", bundle: .module)
        case .failed: String(localized: "semp.handoff.failed", bundle: .module)
        }
    }

    /// The space and the project the work was handed off to, as far as they have names; nil when neither has one.
    var place: String? {
        let names = [spaceName, projectName].compactMap(\.self)
        return names.isEmpty ? nil : names.joined(separator: " \u{00B7} ")
    }

    /// Why the run failed; nil when it did not, or when the app has no wording for the reason.
    var failureReason: String? {
        switch errorCode {
        case "budgetExceeded": String(localized: "semp.handoff.error.budgetExceeded", bundle: .module)
        case "modelError": String(localized: "semp.handoff.error.modelError", bundle: .module)
        case "cancelled": String(localized: "semp.handoff.error.cancelled", bundle: .module)
        case "interrupted": String(localized: "semp.handoff.error.interrupted", bundle: .module)
        default: nil
        }
    }
}

// MARK: - Style
private extension SempHandoffCard {

    var symbol: String {
        switch state {
        case .done: "checkmark.circle.fill"
        case .failed: "exclamationmark.triangle.fill"
        }
    }

    var tint: Color {
        switch state {
        case .done: Theme.Colors.sempSuccess
        case .failed: Theme.Colors.destructive
        }
    }
}

// MARK: - Preview
#Preview {
    VStack(spacing: 16) {
        SempHandoffView(card: SempHandoffCard(
            state: .done, spaceId: "s1", spaceName: "Family", projectName: "Holiday", runId: "r1",
            result: "Done:\n- **3** tasks"
        ))
        SempHandoffView(card: SempHandoffCard(
            state: .failed, spaceId: "s2", spaceName: "Team", projectName: nil, runId: "r2",
            errorCode: "budgetExceeded"
        ))
    }
    .padding()
    .frame(width: 560)
}
