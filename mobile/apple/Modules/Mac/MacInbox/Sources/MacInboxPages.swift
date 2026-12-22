import CoreKit
import MacKit
import SwiftUI

/// The Inbox area: the Inbox and the panel of a new capture.
public enum MacInboxPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .inbox: AnyView(InboxPage(models: models))
        default: nil
        }
    }

    public static func quickCreate(_ what: MacQuickCreate, models: any ScreenModelFactory) -> AnyView? {
        switch what {
        case .capture: AnyView(InboxQuickCapture(models: models))
        case .task, .event, .project, .mail, .recording: nil
        }
    }
}
