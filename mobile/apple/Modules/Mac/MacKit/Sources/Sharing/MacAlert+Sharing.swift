import CoreKit
import Foundation

extension MacAlert {

    /// Asks before a shared project of the person's own goes to the trash.
    public static func deletingSharedProject(named name: String) -> MacAlert {
        MacAlert(
            title: String(localized: "sharing.trash.title", bundle: .module),
            message: String(
                format: String(localized: "sharing.trash.message", bundle: .module), locale: .current, name
            ),
            confirm: String(localized: "sharing.trash.confirm", bundle: .module),
            cancel: String(localized: "sharing.cancel", bundle: .module),
            isDestructive: true
        )
    }

    /// Tells why a shared project cannot be deleted yet; confirming opens its sharing, which lists the events.
    static func eventsInTheWay(_ block: ProjectSharingBlock, obstacle: ProjectTransferObstacle?) -> MacAlert {
        MacAlert(
            title: ProjectTransferObstacle.macFailedText(.return, obstacle: obstacle),
            message: block.macMessage,
            confirm: String(localized: "project.share", bundle: .module),
            cancel: String(localized: "sharing.cancel", bundle: .module)
        )
    }

    /// Asks before a member leaves a shared project.
    public static let leavingSharedProject = MacAlert(
        title: String(localized: "sharing.leave.title", bundle: .module),
        message: String(localized: "sharing.leave.message", bundle: .module),
        confirm: String(localized: "sharing.leave.confirm", bundle: .module),
        cancel: String(localized: "sharing.cancel", bundle: .module),
        isDestructive: true
    )
}
