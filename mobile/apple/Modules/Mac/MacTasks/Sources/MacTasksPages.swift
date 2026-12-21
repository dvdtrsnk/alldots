import CoreKit
import MacKit
import SwiftUI

/// The Tasks area: the task lists, the details of a task or an event and the panel of a new task.
public enum MacTasksPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .tasks, .item:
            AnyView(MacPlaceholderPage(destination).accessibilityIdentifier(MacTasksIdentifiers.page))
        default: nil
        }
    }
}
