import CoreKit
import MacKit
import SwiftUI

/// The chats as a page of the panel, where there is no room for them beside the conversation.
struct SempChatsPage: View {

    // MARK: - Dependencies
    let models: any ScreenModelFactory
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    var body: some View {
        SempChatList(
            makeModel: { [models] in models.makeSempChats() },
            selected: nil,
            open: { navigator.open(.semp(.thread(id: $0.id, title: $0.title))) },
            route: { effect in
                switch effect {
                case .openThread: break
                case .openApprovals: navigator.follow(.semp(.approvals))
                case .openNewChat: navigator.open(.semp(.new))
                }
            }
        )
        .macPage(title: String(localized: "semp.chats.title", bundle: .module), actions: {
            Button { navigator.open(.semp(.new)) } label: { Image(systemName: "square.and.pencil") }
                .macHelp(Text("semp.newChat.open", bundle: .module))
                .accessibilityIdentifier(MacSempIdentifiers.newChat)
        })
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.sempChats = {
        ScriptedSempChatsScreenModel(state: SempChatsState(
            phase: .ready, rows: [.preview], approvals: [.preview], approvalCount: 1
        ))
    }
    return SempChatsPage(models: models).frame(width: 340, height: 520)
}

// MARK: - Preview state
extension SempChatRow {

    static let preview = SempChatRow(
        id: "t1", type: .chat, title: "Plan for today", previewText: "Two meetings and a call.",
        lastActivityAt: "2026-12-21T08:00:09Z"
    )
}
