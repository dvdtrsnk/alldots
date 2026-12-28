import CoreKit

extension ProjectSharingBlock {

    /// Why the project cannot be shared now.
    public var macMessage: String {
        switch self {
        case .transferRunning: String(localized: "sharing.blocked.transferRunning", bundle: .module)
        case .systemProject: String(localized: "sharing.blocked.systemProject", bundle: .module)
        case .partOfShared: String(localized: "sharing.blocked.partOfShared", bundle: .module)
        case .accountInactive: String(localized: "sharing.blocked.accountInactive", bundle: .module)
        case .eventsNotSaved: String(localized: "sharing.blocked.eventsNotSaved", bundle: .module)
        case .calendarSignIn: String(localized: "sharing.blocked.calendarSignIn", bundle: .module)
        }
    }
}

extension ProjectTransferObstacle {

    /// The reason to give for events in the way of a move in `direction`; nil for a full disk, which names none.
    public func macReason(after direction: ProjectTransferDirection) -> String? {
        switch (self, direction) {
        case (.eventsNotSaved, .share): ProjectSharingBlock.eventsNotSaved.macMessage
        case (.eventsNotSaved, .return): String(localized: "sharing.blocked.eventsNotSaved.end", bundle: .module)
        case (.calendarSignIn, _): ProjectSharingBlock.calendarSignIn.macMessage
        case (.storageFull, _): nil
        }
    }

    /// What a failed move in `direction` says, `obstacle` being why it failed when the server told.
    public static func macFailedText(
        _ direction: ProjectTransferDirection, obstacle: ProjectTransferObstacle?
    ) -> String {
        switch (obstacle, direction) {
        case (.storageFull, _): String(localized: "sharing.failed.storageFull", bundle: .module)
        case (.eventsNotSaved, .share), (.calendarSignIn, .share):
            String(localized: "sharing.failed.share.events", bundle: .module)
        case (.eventsNotSaved, .return), (.calendarSignIn, .return):
            String(localized: "sharing.failed.return.events", bundle: .module)
        case (nil, .share): String(localized: "sharing.failed.share", bundle: .module)
        case (nil, .return): String(localized: "sharing.failed.return", bundle: .module)
        }
    }
}
