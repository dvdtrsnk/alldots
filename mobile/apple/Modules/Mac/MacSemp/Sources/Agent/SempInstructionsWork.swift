import AppKit
import Combine
import CoreKit
import MacKit

/// The instructions being written on the pages of agents. The app asks for them before it quits, so that the words of
/// the last second are saved too.
@MainActor
final class SempInstructionsWork {

    // MARK: - Page
    /// What one page has open: its model and the texts of its fields.
    @MainActor
    final class Page: ObservableObject {

        let store: ScreenStore<SempProjectAgentState, SempProjectAgentAction, SempProjectAgentEffect>
        /// The texts changed since they were last handed to the model.
        var drafts: [SempSection: String] = [:]
        private var following: AnyCancellable?

        init(_ model: any SempProjectAgentScreenModel) {
            store = ScreenStore(model)
            following = store.objectWillChange.sink { [weak self] in self?.objectWillChange.send() }
        }

        /// Hands the texts over; the model saves them one after another.
        func flush() {
            for (section, text) in drafts { store.send(.saveSection(section, text: text)) }
            drafts = [:]
        }

        var isSaving: Bool { store.currentState.saveState == .saving }
    }

    // MARK: - Properties
    static let shared = SempInstructionsWork()
    /// How long a save may take before the person is asked.
    static let patience: Duration = .seconds(8)
    private var pages: [ObjectIdentifier: Page] = [:]
    /// Asks whether to quit without the words that could not be saved.
    var confirmsLoss: @MainActor () -> Bool = SempInstructionsWork.askAboutLoss

    // MARK: - Methods
    func open(_ page: Page) {
        MacOpenWork.shared.register(self)
        pages[ObjectIdentifier(page)] = page
    }

    /// The page is gone. A save under way keeps it until it is done.
    func close(_ page: Page) {
        page.flush()
        Task {
            await settle(page)
            pages[ObjectIdentifier(page)] = nil
        }
    }

    // MARK: - Private
    private func settle(_ page: Page) async {
        let deadline = ContinuousClock.now + Self.patience
        while page.isSaving, ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    private static func askAboutLoss() -> Bool {
        let alert = NSAlert()
        alert.messageText = String(localized: "semp.agent.quit.title", bundle: .module)
        alert.informativeText = String(localized: "semp.agent.quit.text", bundle: .module)
        alert.addButton(withTitle: String(localized: "semp.agent.quit.stay", bundle: .module))
        alert.addButton(withTitle: String(localized: "semp.agent.quit.leave", bundle: .module))
        return alert.runModal() == .alertSecondButtonReturn
    }
}

// MARK: - Protocol conformance
extension SempInstructionsWork: MacWorkKeeping {

    var hasWork: Bool { pages.values.contains { !$0.drafts.isEmpty || $0.isSaving } }

    func finish() async -> Bool {
        let open = pages.values.filter { !$0.drafts.isEmpty || $0.isSaving }
        open.forEach { $0.flush() }
        for page in open { await settle(page) }
        // A conflict took the newer instructions of the server and left what was written here in the fields.
        let isSaved = open.allSatisfy { [.saved, .idle].contains($0.store.currentState.saveState) }
        return isSaved || confirmsLoss()
    }

    func sessionEnded() { pages = [:] }
}
