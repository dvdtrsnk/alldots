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
