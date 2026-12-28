import CoreKit
import MacKit
import SwiftUI

/// The sharing of a project: a sheet over the window, and no page of its own.
public enum MacSharingPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? { nil }

    public static func sharing(projectId: String, models: any ScreenModelFactory) -> AnyView? {
        AnyView(MacSharingSheet(projectId: projectId, models: models))
    }
}
