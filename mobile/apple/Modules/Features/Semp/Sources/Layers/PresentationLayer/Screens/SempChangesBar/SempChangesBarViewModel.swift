import Combine
import CoreKit
import Foundation

/// Thin adapter between the bar over a page with a reply's changes and its shared screen model.
@MainActor
final class SempChangesBarViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any SempReviewScreenModel

    // MARK: - Published Properties
    @Published private(set) var state: SempReviewState

    // MARK: - Init
    init(model: any SempReviewScreenModel) {
        self.model = model
        state = model.state
    }

    // MARK: - Methods
    func observe() async {
        await model.observe(onState: { [weak self] in self?.state = $0 }, onEffect: { _ in })
    }

    func send(_ action: SempReviewAction) {
        model.send(action)
    }
}
