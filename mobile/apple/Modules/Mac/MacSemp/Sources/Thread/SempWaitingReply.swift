import CoreKit
import MacKit
import SwiftUI

/// A reply that is not there yet: Semp thinks or works; nobody has taken the message up for a while; or the chat has
/// stopped asking for the answer, when it says so and offers to ask again.
struct SempWaitingReply: View {

    // MARK: - Dependencies
    let entry: SempEntry
    let isAsking: Bool
    let send: (SempThreadAction) -> Void

    // MARK: - Body
    @ViewBuilder var body: some View {
        if !isAsking {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 7) {
                    Image(systemName: "clock").font(.system(size: 12))
                    Text("semp.reply.givenUp", bundle: .module)
                }
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                hint(Text("semp.reply.givenUp.hint", bundle: .module))
                HStack(spacing: 8) {
                    Button { send(.refresh) } label: { Text("semp.reply.checkAgain", bundle: .module) }
                        .buttonStyle(.sempOutline)
                        .accessibilityIdentifier(MacSempIdentifiers.checkAgain)
                    detailsButton
                }
                .padding(.top, 2)
            }
        } else if entry.notTaken {
            VStack(alignment: .leading, spacing: 6) {
                SempProgressLine(text: Text("semp.reply.notTaken", bundle: .module))
                hint(Text("semp.reply.notTaken.hint", bundle: .module))
                detailsButton.padding(.top, 2)
            }
        } else if entry.replyPhase == .working {
            SempProgressLine(text: Text("semp.reply.working", bundle: .module))
        } else {
            SempProgressLine(text: Text("semp.reply.thinking", bundle: .module))
        }
    }

    // MARK: - Subviews
    private func hint(_ text: Text) -> some View {
        text
            .font(MacTypography.caption)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var detailsButton: some View {
        Button { send(.open(.status)) } label: { Text("semp.reply.details", bundle: .module) }
            .buttonStyle(.sempOutline)
            .accessibilityIdentifier(MacSempIdentifiers.replyDetails)
    }
}
