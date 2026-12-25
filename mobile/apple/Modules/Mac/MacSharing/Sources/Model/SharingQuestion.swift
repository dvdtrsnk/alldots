import CoreKit
import Foundation
import MacKit

/// What the sheet asks before it sends.
enum SharingQuestion {

    case end
    case leave
    case remove(ProjectPersonRow)
    case handOver(ProjectPersonRow)
    case revoke(ProjectPendingInvitationRow)
    case replaceFeedLink
    case revokeFeedLink

    var action: ProjectSharingAction {
        switch self {
        case .end: .end(trash: false)
        case .leave: .leave
        case .remove(let person): .remove(userId: person.userId)
        case .handOver(let person): .handOver(userId: person.userId)
        case .revoke(let invitation): .revoke(invitationId: invitation.id)
        case .replaceFeedLink: .replaceFeedLink
        case .revokeFeedLink: .revokeFeedLink
        }
    }

    var alert: MacAlert {
        switch self {
        case .end:
            make("sharing.end.title", "sharing.end.message", "sharing.end.confirm")
        case .leave:
            .leavingSharedProject
        case .remove(let person):
            make("sharing.remove.title", "sharing.remove.message", "sharing.remove.confirm", about: person.name)
        case .handOver(let person):
            make(
                "sharing.handOver.title", "sharing.handOver.message", "sharing.handOver.confirm",
                inMessage: person.name, isDestructive: false
            )
        case .revoke(let invitation):
            make("sharing.revoke.title", "sharing.revoke.message", "sharing.revoke.confirm", about: invitation.email)
        case .replaceFeedLink:
            make(
                "sharing.feed.replace.title", "sharing.feed.replace.message", "sharing.feed.replace.confirm",
                isDestructive: false
            )
        case .revokeFeedLink:
            make("sharing.feed.revoke.title", "sharing.feed.revoke.message", "sharing.feed.revoke.confirm")
        }
    }

    private func make(
        _ title: String.LocalizationValue,
        _ message: String.LocalizationValue,
        _ confirm: String.LocalizationValue,
        about name: String? = nil,
        inMessage person: String? = nil,
        isDestructive: Bool = true
    ) -> MacAlert {
        var titleText = String(localized: title, bundle: .module)
        var messageText = String(localized: message, bundle: .module)
        if let name { titleText = String(format: titleText, locale: .current, name) }
        if let person { messageText = String(format: messageText, locale: .current, person) }
        return MacAlert(
            title: titleText, message: messageText, confirm: String(localized: confirm, bundle: .module),
            cancel: String(localized: "sharing.cancel", bundle: .module), isDestructive: isDestructive
        )
    }
}
