@preconcurrency internal import SharedSDK

// MARK: - Sharing
extension SharedScreenModelFactory {

    public func makeProjectSharing(projectId: String) -> any ProjectSharingScreenModel {
        SharedProjectSharingScreenModel(sdk.sharing.sharingViewModel(projectId: projectId))
    }

    public func makeProjectInvitations() -> any ProjectInvitationsScreenModel {
        SharedProjectInvitationsScreenModel(sdk.sharing.invitationsViewModel())
    }
}
