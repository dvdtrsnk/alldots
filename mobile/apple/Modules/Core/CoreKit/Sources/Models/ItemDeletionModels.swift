import Foundation

public struct ImpactEntry: Equatable, Sendable {

    public let databaseKey: String?
    public let count: Int

    public init(databaseKey: String?, count: Int) {
        self.databaseKey = databaseKey
        self.count = count
    }
}

/// What deleting the item reaches, to be stated before it is confirmed.
public struct ImpactView: Equatable, Sendable {

    public let related: [ImpactEntry]
    public let nestedItems: Int
    public let nestedPages: Int
    public let takenOverValues: Int
    public let seriesInstances: Int
    public let attachments: Int
    public let hostEvents: Int
    /// The projects directly below a project that become top-level projects when it is deleted.
    public let subprojects: Int

    public init(
        related: [ImpactEntry],
        nestedItems: Int,
        nestedPages: Int,
        takenOverValues: Int,
        seriesInstances: Int,
        attachments: Int,
        hostEvents: Int,
        subprojects: Int = 0
    ) {
        self.related = related
        self.nestedItems = nestedItems
        self.nestedPages = nestedPages
        self.takenOverValues = takenOverValues
        self.seriesInstances = seriesInstances
        self.attachments = attachments
        self.hostEvents = hostEvents
        self.subprojects = subprojects
    }
}

/// The delete confirmation: it first reads the impact, then waits for the person.
public struct DeletionView: Equatable, Sendable {

    public let loading: Bool
    public let failure: Failed?
    public let impact: ImpactView?
    public let deleting: Bool

    public init(loading: Bool, failure: Failed?, impact: ImpactView?, deleting: Bool) {
        self.loading = loading
        self.failure = failure
        self.impact = impact
        self.deleting = deleting
    }
}
