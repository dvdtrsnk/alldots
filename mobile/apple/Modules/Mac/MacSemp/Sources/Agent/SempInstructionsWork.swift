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
        /// The tenant of the project, nil for the person's own.
        let spaceId: String?
        let store: ScreenStore<SempProjectAgentState, SempProjectAgentAction, SempProjectAgentEffect>
        /// The texts changed since they were last handed to the model.
        @Published private(set) var drafts: [SempSection: String] = [:]
        /// The text each part being written began from. It stays while the person writes on, so that words a newer text
        /// took the place of are never saved over it unnoticed; the person who comes back to the field means to.
        private var began: [SempSection: String] = [:]
        /// Whether the page left the screen; it then lives on only for what is not saved yet.
        fileprivate var isClosed = false
        /// The trying of a closed page.
        fileprivate var trying: Task<Void, Never>?
        private var following: AnyCancellable?

        init(projectId: String, spaceId: String?, _ model: any SempProjectAgentScreenModel) {
            self.projectId = projectId
            self.spaceId = spaceId
            store = ScreenStore(model)
            following = store.objectWillChange.sink { [weak self] in self?.objectWillChange.send() }
        }

        /// The field of `section` shows on a page that was opened or loaded again: what is written in it from here on
        /// is written over the text the model has. Words not handed over yet keep the text they began from.
        func begin(_ section: SempSection) {
            if drafts[section] == nil { began[section] = nil }
        }

        /// The field of `section` holds `text` in place of `shown`. A field that took the newer text in place of the
        /// person's words has nothing to save; the words stay among what the server does not have.
        func write(_ text: String, in section: SempSection, over shown: String) {
            let current = store.currentState.sections.text(of: section)
            if text == current {
                began[section] = text
                guard store.currentState.refusedInstructions[section] == nil else { return drafts[section] = nil }
            } else if began[section] == nil {
                began[section] = store.currentState.refusedInstructions[section] == nil ? shown : current
            }
            drafts[section] = text
        }

        /// Hands the texts over; the model saves them one after another.
        func flush() {
            for (section, text) in drafts {
                store.send(.saveSection(section, from: began[section] ?? text, text: text))
                if store.currentState.refusedInstructions[section] == nil { began[section] = text }
            }
            drafts = [:]
        }

        /// Answers the finding once what was written is saved, because the model takes no answer before.
        func answer(_ answer: SempDriftAnswer) {
            guard !drafts.isEmpty else { return store.write(.resolveDrift(answer)) }
            flush()
            let finding = store.currentState.finding
            Task {
                await settle()
                guard store.currentState.canAnswerFinding, store.currentState.finding == finding else { return }
                store.write(.resolveDrift(answer))
            }
        }

        /// Waits for the save under way, but not for longer than a person would.
        fileprivate func settle() async {
            let deadline = ContinuousClock.now + SempInstructionsWork.patience
            while isSaving, ContinuousClock.now < deadline {
                guard (try? await Task.sleep(for: .milliseconds(50))) != nil else { return }
            }
        }

        /// The person left the field of `section`.
        func leave(_ section: SempSection) {
            flush()
            began[section] = nil
        }

        /// Hands over everything the server does not have, also what an earlier save did not take. Words that newer
        /// instructions took the place of are not sent over them.
        func flushAll() {
            flush()
            if store.currentState.hasUnsavedInstructions, !isSaving { store.send(.retrySave) }
        }

        /// What was last written in `section`, when it is not what the model shows there.
        func written(in section: SempSection) -> String? {
            drafts[section] ?? store.currentState.refusedInstructions[section]
        }

        var isSaving: Bool { store.currentState.saveState == .saving }

        /// Whether trying to save again may help.
        fileprivate var canRetry: Bool { !drafts.isEmpty || store.currentState.hasUnsavedInstructions }

        /// Whether the server lacks something that was written here.
        var hasUnsaved: Bool { canRetry || !store.currentState.refusedInstructions.isEmpty }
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
    /// The page for a project of a tenant: a closed one of that tenant that still holds unsaved words, so that the
    /// person sees them again, or a new one. Words written before a project was shared never come back into the shared
    /// instructions.
    func page(projectId: String, spaceId: String?, make: () -> any SempProjectAgentScreenModel) -> Page {
        let kept = pages.values.first {
            $0.projectId == projectId && $0.spaceId == spaceId && $0.isClosed && $0.hasUnsaved
        }
        return kept ?? Page(projectId: projectId, spaceId: spaceId, make())
    }

    func open(_ page: Page) {
        openWork.register(self)
        page.isClosed = false
        page.trying?.cancel()
        pages[ObjectIdentifier(page)] = page
    }

    /// The page is gone. It is kept, and goes on trying, until its words are saved. Words that newer instructions took
    /// the place of are only kept: the person sees them on the way back, or is asked about them before they are lost.
    func close(_ page: Page) {
        page.flushAll()
        page.isClosed = true
        page.trying?.cancel()
        page.trying = Task {
            await page.settle()
            while isKept(page), page.canRetry {
                guard (try? await Task.sleep(for: pause)) != nil, isKept(page) else { return }
                page.flushAll()
                await page.settle()
            }
            if !Task.isCancelled, isKept(page), !page.hasUnsaved { pages[ObjectIdentifier(page)] = nil }
        }
    }

    // MARK: - Private
    /// Whether the closed `page` still waits for its save: it was not opened again, and the session goes on.
    private func isKept(_ page: Page) -> Bool { page.isClosed && pages[ObjectIdentifier(page)] != nil }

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
        for page in open { await page.settle() }
        return !open.contains(where: \.hasUnsaved) || confirmsLoss(openWork.isSigningOut)
    }

    func sessionEnded() {
        pages.values.forEach { $0.trying?.cancel() }
        pages = [:]
    }
}
