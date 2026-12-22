import CoreKit
import MacKit
import SwiftUI

/// A reply that is not there yet: Semp thinks or works; nobody has taken the message up for a while; or the chat has
/// stopped asking for the answer, when it says so and offers to ask again.
struct SempWaitingReply: View {

    // MARK: - Stage
    enum Stage: Equatable {

        case thinking
        case working
        case notTaken
        case givenUp

        /// How long a message waits for its turn before the chat says that nobody has taken it.
        static let patience: TimeInterval = 60

        init(phase: SempReplyPhase, since: Date?, isAsking: Bool, now: Date) {
            if !isAsking {
                self = .givenUp
            } else if phase == .working {
                self = .working
            } else {
                self = since.map { now.timeIntervalSince($0) >= Self.patience } == true ? .notTaken : .thinking
            }
        }
    }

    // MARK: - Dependencies
    let entry: SempEntry
    let isAsking: Bool
    let send: (SempThreadAction) -> Void

    // MARK: - Body
    var body: some View {
        TimelineView(.periodic(from: .now, by: 10)) { context in
            let since = entry.createdAt.flatMap(SempTime.date)
            switch Stage(phase: entry.replyPhase, since: since, isAsking: isAsking, now: context.date) {
            case .thinking: SempProgressLine(text: Text("semp.reply.thinking", bundle: .module))
            case .working: SempProgressLine(text: Text("semp.reply.working", bundle: .module))
            case .notTaken:
                VStack(alignment: .leading, spacing: 6) {
                    SempProgressLine(text: Text("semp.reply.notTaken", bundle: .module))
                    hint(Text("semp.reply.notTaken.hint", bundle: .module))
                    detailsButton.padding(.top, 2)
                }
            case .givenUp:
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
            }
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
