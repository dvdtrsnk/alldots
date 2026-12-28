import CoreKit
import Foundation

/// What the person is asked to confirm before it is sent.
enum SharingConfirmation: Equatable {

    case end
    case trash
    case leave
    case remove(ProjectPersonRow)
    case handOver(ProjectPersonRow)
    case replaceFeedLink
    case revokeFeedLink

    var isDestructive: Bool {
        switch self {
        case .end, .trash, .leave, .remove, .revokeFeedLink: true
        case .handOver, .replaceFeedLink: false
        }
    }

    func title(bundle: Bundle = .module) -> String {
        switch self {
        case .end: String(localized: "sharing.end", bundle: bundle)
        case .trash: String(localized: "sharing.trash", bundle: bundle)
        case .leave: String(localized: "sharing.leave", bundle: bundle)
        case .remove(let person): String(localized: "sharing.remove.title \(person.name)", bundle: bundle)
        case .handOver(let person): String(localized: "sharing.handOver.title \(person.name)", bundle: bundle)
        case .replaceFeedLink: String(localized: "sharing.feed.replace", bundle: bundle)
        case .revokeFeedLink: String(localized: "sharing.feed.revoke", bundle: bundle)
        }
    }

    func message(bundle: Bundle = .module) -> String {
        switch self {
        case .end: String(localized: "sharing.end.message", bundle: bundle)
        case .trash: String(localized: "sharing.trash.message", bundle: bundle)
        case .leave: String(localized: "sharing.leave.message", bundle: bundle)
        case .remove: String(localized: "sharing.remove.message", bundle: bundle)
        case .handOver(let person): String(localized: "sharing.handOver.message \(person.name)", bundle: bundle)
        case .replaceFeedLink: String(localized: "sharing.feed.replace.confirm", bundle: bundle)
        case .revokeFeedLink: String(localized: "sharing.feed.revoke.confirm", bundle: bundle)
        }
    }

    func action(bundle: Bundle = .module) -> String {
        switch self {
        case .end: String(localized: "sharing.end", bundle: bundle)
        case .trash: String(localized: "sharing.trash", bundle: bundle)
        case .leave: String(localized: "sharing.leave", bundle: bundle)
        case .remove: String(localized: "sharing.remove", bundle: bundle)
        case .handOver: String(localized: "sharing.handOver", bundle: bundle)
        case .replaceFeedLink: String(localized: "sharing.feed.replace", bundle: bundle)
        case .revokeFeedLink: String(localized: "sharing.feed.revoke", bundle: bundle)
        }
    }
}
