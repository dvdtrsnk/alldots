import CoreKit
import SwiftUI

/// Where the waiting invitations are drawn: a card on top of a list, or a section of a form.
public enum ProjectInvitationsStyle {

    case card
    case section
}

/// The screens of the Sharing feature: the sheet of one project's sharing, and the waiting invitations.
@MainActor
public enum SharingScreenFactory {

    // MARK: - Screens
    public static func sharing(
        makeModel: @escaping @MainActor () -> any ProjectSharingScreenModel,
        router: any SharingRouting
    ) -> some View {
        SharingScreen(viewModel: SharingViewModel(model: makeModel(), router: router))
    }

    /// `content` receives the invitations as a view to place inside its own list or form, where it may show nothing.
    public static func invitations<Content: View>(
        style: ProjectInvitationsStyle,
        makeModel: @escaping @MainActor () -> any ProjectInvitationsScreenModel,
        router: any SharingRouting,
        @ViewBuilder content: @escaping @MainActor (AnyView) -> Content
    ) -> some View {
        ProjectInvitationsHost(
            viewModel: ProjectInvitationsViewModel(model: makeModel(), router: router),
            style: style,
            content: content
        )
    }
}
