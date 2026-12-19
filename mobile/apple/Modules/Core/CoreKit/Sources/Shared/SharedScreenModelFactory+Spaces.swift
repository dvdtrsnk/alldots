@preconcurrency internal import SharedSDK

// MARK: - Spaces
extension SharedScreenModelFactory {

    public func makeSpaces() -> any SpacesScreenModel {
        SharedSpacesScreenModel(sdk.spaces.spacesViewModel())
    }

    public func makeSpaceSettings(spaceId: String) -> any SpaceSettingsScreenModel {
        SharedSpaceSettingsScreenModel(sdk.spaces.spaceSettingsViewModel(spaceId: spaceId))
    }

    public func makeSpace(spaceId: String) -> any ContentScreenModelFactory {
        SharedSpaceScreenModelFactory(sdk.space(spaceId: spaceId))
    }

    public func makeLostSpaces() -> any LostSpacesModel {
        SharedLostSpaces(sdk)
    }
}
