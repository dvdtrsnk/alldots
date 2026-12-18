@preconcurrency internal import SharedSDK

// MARK: - Spaces
extension SharedScreenModelFactory {

    public func makeSpaces() -> any SpacesScreenModel {
        SharedSpacesScreenModel(sdk.spaces.spacesViewModel())
    }

    public func makeSpaceSettings(spaceId: String) -> any SpaceSettingsScreenModel {
        SharedSpaceSettingsScreenModel(sdk.spaces.spaceSettingsViewModel(spaceId: spaceId))
    }
}
