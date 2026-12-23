import AppKit
import Combine
import CoreKit
import MacKit

/// The instructions being written on the pages of agents. The app asks for them before it quits and before the person
/// signs out, so that the words of the last second are saved too and the ones that cannot be are not lost unasked.
@MainActor
final class SempInstructionsWork {

    // MARK: - Page
    /// What one page has open: its model and the texts of its fields.
    @MainActor
    final class Page: ObservableObject {

        let projectId: String
        let store: ScreenStore<SempProjectAgentState, SempProjectAgentAction, SempProjectAgentEffect>
        /// The texts changed since they were last handed to the model.
        private(set) var drafts: [SempSection: String] = [:]
        /// The texts handed to the model since the last time it had saved everything.
        private var sent: [SempSection: String] = [:]
        /// Whether the page left the screen; it then lives on only for what is not saved yet.
        fileprivate var isClosed = false
        private var following: AnyCancellable?

        init(projectId: String, _ model: any SempProjectAgentScreenModel) {
            self.projectId = projectId
            store = ScreenStore(model)
            following = store.objectWillChange.sink { [weak self] in
                self?.forgetSaved()
                self?.objectWillChange.send()
            }
        }

        func write(_ text: String, in section: SempSection) { drafts[section] = text }

        /// Hands the texts over; the model saves them one after another.
        func flush() {
            forgetSaved()
            sent.merge(drafts) { _, newer in newer }
            for (section, text) in drafts { store.send(.saveSection(section, text: text)) }
            drafts = [:]
        }

        /// Hands over everything the server does not have, also what an earlier save did not take. Over newer
        /// instructions only what a field on the screen still holds, as leaving that field does.
        func flushAll() {
            let refused = refused
            if !isClosed, store.currentState.saveState == .conflict { drafts.merge(refused) { newer, _ in newer } }
            flush()
            if !refused.isEmpty { store.send(.retrySave) }
        }

        /// What was last written in `section`, as long as it may not be saved.
        func written(in section: SempSection) -> String? { drafts[section] ?? sent[section] }

        /// The texts handed over that the server does not have and no save is under way for.
        private var refused: [SempSection: String] {
            let state = store.currentState
            switch state.saveState {
            case .saving, .saved: return [:]
            case .failed: return sent
            // Loading the page again after a failure ends at `.idle` too.
            case .idle, .conflict: return sent.filter { state.sections.text(of: $0.key) != $0.value }
            }
        }

        private func forgetSaved() {
            if store.currentState.saveState == .saved { sent = [:] }
        }

        var isSaving: Bool { store.currentState.saveState == .saving }

        /// Whether the server lacks something that was written here.
        var hasUnsaved: Bool {
            !drafts.isEmpty || isSaving || !refused.isEmpty
        }
    }

    // MARK: - Properties
    static let shared = SempInstructionsWork()
    /// How long a save may take before the person is asked.
    static let patience: Duration = .seconds(8)
    private let openWork: MacOpenWork
    /// How long a closed page waits before it tries again to save what could not be saved.
    private let pause: Duration
    private var pages: [ObjectIdentifier: Page] = [:]
    /// Asks whether to lose the words that could not be saved; `true` is passed when the person signs out, not quits.
    private let confirmsLoss: @MainActor (Bool) -> Bool

    // MARK: - Init
    init(
        openWork: MacOpenWork = .shared,
        pause: Duration = .seconds(15),
        confirmsLoss: @escaping @MainActor (Bool) -> Bool = SempInstructionsWork.askAboutLoss
    ) {
        self.openWork = openWork
        self.pause = pause
        self.confirmsLoss = confirmsLoss
    }

    // MARK: - Methods
    /// The page for a project: a closed one that still holds unsaved words, so that the person sees them again, or a
    /// new one.
    func page(projectId: String, make: () -> any SempProjectAgentScreenModel) -> Page {
        let kept = pages.values.first { $0.projectId == projectId && $0.isClosed && $0.hasUnsaved }
        return kept ?? Page(projectId: projectId, make())
    }

    func open(_ page: Page) {
        openWork.register(self)
        page.isClosed = false
        pages[ObjectIdentifier(page)] = page
    }

    /// The page is gone. It is kept, and goes on trying, until its words are saved.
    func close(_ page: Page) {
        page.flushAll()
        page.isClosed = true
        Task {
            await settle(page)
            while isKept(page), page.hasUnsaved {
                try? await Task.sleep(for: pause)
                guard isKept(page) else { return }
                page.flushAll()
                await settle(page)
            }
            if isKept(page) { pages[ObjectIdentifier(page)] = nil }
        }
    }

    // MARK: - Private
    /// Whether the closed `page` still waits for its save: it was not opened again, and the session goes on.
    private func isKept(_ page: Page) -> Bool { page.isClosed && pages[ObjectIdentifier(page)] != nil }

    private func settle(_ page: Page) async {
        let deadline = ContinuousClock.now + Self.patience
        while page.isSaving, ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    private static func askAboutLoss(signsOut: Bool) -> Bool {
        let alert = NSAlert()
        alert.messageText = String(localized: "semp.agent.quit.title", bundle: .module)
        alert.informativeText = signsOut
            ? String(localized: "semp.agent.signOut.text", bundle: .module)
            : String(localized: "semp.agent.quit.text", bundle: .module)
        alert.addButton(withTitle: String(localized: "semp.agent.quit.stay", bundle: .module))
        alert.addButton(withTitle: signsOut
            ? String(localized: "semp.agent.signOut.leave", bundle: .module)
            : String(localized: "semp.agent.quit.leave", bundle: .module)
        ).hasDestructiveAction = true
        return alert.runModal() == .alertSecondButtonReturn
    }
}

// MARK: - Protocol conformance
extension SempInstructionsWork: MacWorkKeeping {

    var hasWork: Bool { pages.values.contains(where: \.hasUnsaved) }

    func finish() async -> Bool {
        let open = pages.values.filter(\.hasUnsaved)
        open.forEach { $0.flushAll() }
        for page in open { await settle(page) }
        return !open.contains(where: \.hasUnsaved) || confirmsLoss(openWork.isSigningOut)
    }

    func sessionEnded() { pages = [:] }
}
