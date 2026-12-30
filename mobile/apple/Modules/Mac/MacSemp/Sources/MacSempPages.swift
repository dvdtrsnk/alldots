import CoreKit
import MacKit
import SwiftUI

/// The Semp area: Semp's places, as a page and in the panel at the side of the window, and the agent of a project.
public enum MacSempPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .semp(let place): AnyView(SempPlacePage(place: place, models: models))
        case .projectAgent(let projectId, let spaceId):
            AnyView(SempAgentPage(projectId: projectId, spaceId: spaceId, models: models))
        case .aiChanges(let messageId, let itemId):
            AnyView(SempReviewPage(messageId: messageId, itemId: itemId, models: models))
        default: nil
        }
    }
}

/// A place of Semp in the shape its surroundings ask for: a tab has room for the chats beside the conversation, the
/// panel and the peek show one of them.
private struct SempPlacePage: View {

    // MARK: - Dependencies
    let place: MacSempPlace
    let models: any ScreenModelFactory
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - Body
    var body: some View {
        if let conversation {
            SempThreadPage(place: conversation, models: models, showsChats: hasRoom)
        } else {
            page.modifier(SempObjectsForwarding())
        }
    }

    // MARK: - Subviews
    /// The conversation the place starts with: in a tab the chats are the list beside the latest one.
    private var conversation: MacSempPlace? {
        switch place {
        case .thread: place
        case .chats: hasRoom ? .latest : nil
        case .approvals, .status, .run: nil
        }
    }

    @ViewBuilder private var page: some View {
        switch place {
        case .thread: EmptyView()
        case .chats: SempChatsPage(models: models)
        case .approvals: SempApprovalsPage(models: models)
        case .status: SempStatusPage(models: models)
        case .run(let id, let messageId, let spaceId):
            SempRunPage(runId: id, messageId: messageId, spaceId: spaceId, models: models)
        }
    }

    private var hasRoom: Bool { placement == .tab || placement == .window }
}
