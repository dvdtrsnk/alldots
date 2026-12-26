import CoreKit
import OverviewFeature
import SharingFeature
import SwiftUI

/// The root screen of the Overview tab.
enum OverviewTab {

    @MainActor
    static func root(_ composition: AppComposition) -> some View {
        SharingScreenFactory.invitations(
            style: .card,
            makeModel: { composition.models.makeProjectInvitations() },
            router: AppSharingRouter(context: composition.navigation),
            content: { invitations in
                OverviewScreenFactory.overview(
                    top: invitations,
                    makeModel: { composition.makePersonalOverview() },
                    makeSearch: { composition.models.makeSearch() },
                    router: composition.overviewRouter
                )
            }
        )
    }
}
