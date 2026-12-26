@preconcurrency internal import SharedSDK

extension SharedSDK.ItemMoveRefusal {

    /// Case by case, so that a new Kotlin case fails the build here.
    var refusal: CoreKit.ItemMoveRefusal {
        switch self {
        case .notFound: .notFound
        case .readOnly: .readOnly
        case .ownerRequired: .ownerRequired
        case .projectShared: .projectShared
        case .transferRunning: .transferRunning
        case .eventsNotSaved: .eventsNotSaved
        case .calendarSignIn: .calendarSignIn
        }
    }
}

extension SharedSDK.ItemMoveAudience {

    var audience: CoreKit.ItemMoveAudience {
        switch self {
        case .othersSee: .othersSee
        case .othersLose: .othersLose
        case .othersChange: .othersChange
        }
    }
}

extension CoreKit.ItemMoveOffer {

    init(_ offer: SharedSDK.ItemMoveOffer) {
        self.init(
            itemId: offer.itemId,
            title: offer.title,
            projectId: offer.projectId,
            projectTitle: offer.projectTitle,
            audience: offer.audience.audience,
            contents: offer.contents.map(CoreKit.ProjectSharingContents.init)
        )
    }
}

extension CoreKit.ItemMoveView {

    init(_ view: SharedSDK.ItemMoveView) {
        self.init(
            offer: view.offer.map(CoreKit.ItemMoveOffer.init),
            working: view.working,
            preparing: view.preparing,
            refusal: view.refusal?.refusal,
            failure: view.failure.map(CoreKit.FailureKind.init),
            events: view.events.map(CoreKit.BlockingEvent.init)
        )
    }
}
