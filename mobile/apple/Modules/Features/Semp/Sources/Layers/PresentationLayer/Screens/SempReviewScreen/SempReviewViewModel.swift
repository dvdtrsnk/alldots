import Combine
import CoreKit
import Foundation

/// Thin adapter between the review of a reply's changes and its shared screen model.
@MainActor
final class SempReviewViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any SempReviewScreenModel
    private let router: any SempRouting

    // MARK: - Published Properties
    @Published private(set) var state: SempReviewState

    // MARK: - Init
    init(model: any SempReviewScreenModel, router: any SempRouting) {
        self.model = model
        self.router = router
        state = model.state
    }

    // MARK: - Methods
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func send(_ action: SempReviewAction) {
        model.send(action)
    }
}

// MARK: - Private
private extension SempReviewViewModel {

    func route(_ effect: SempReviewEffect) {
        switch effect {
        case .close(let itemId, let databaseKey, let spaceId, let itemExists):
            if itemExists {
                router.showItem(itemId: itemId, databaseKey: databaseKey, spaceId: spaceId)
            } else {
                router.closeReview()
            }
        }
    }
}
