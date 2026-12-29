@preconcurrency internal import SharedSDK

// MARK: - Spaces
extension SharedScreenModelFactory {

    public func makeSpace(spaceId: String) -> any SpaceScreenModelFactory {
        SharedSpaceScreenModelFactory(sdk.space(spaceId: spaceId))
    }

    public func makeLostSpaces() -> any LostSpacesModel {
        SharedLostSpaces(sdk)
    }
}
