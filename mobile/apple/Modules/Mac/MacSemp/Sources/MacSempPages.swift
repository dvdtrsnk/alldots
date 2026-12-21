import CoreKit
import MacKit
import SwiftUI

/// The Semp area: Semp's places, as a page and in the panel at the side of the window, and the agent of a project.
public enum MacSempPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .semp(let place): AnyView(SempPlacePage(place: place, models: models))
        case .projectAgent(let projectId): AnyView(SempAgentPage(projectId: projectId, models: models))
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
        switch place {
        case .thread: SempThreadPage(place: place, models: models, showsChats: hasRoom)
        case .chats:
            if hasRoom {
                SempThreadPage(place: .latest, models: models, showsChats: true)
            } else {
                SempChatsPage(models: models).modifier(SempObjectsForwarding())
            }
        case .approvals: SempApprovalsPage(models: models).modifier(SempObjectsForwarding())
        case .status: SempStatusPage(models: models).modifier(SempObjectsForwarding())
        case .run(let id, let messageId):
            SempRunPage(runId: id, messageId: messageId, models: models).modifier(SempObjectsForwarding())
        }
    }

    private var hasRoom: Bool { placement == .tab || placement == .window }
}
