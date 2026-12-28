import AppKit
import CoreKit
import MacKit

/// The edits of a project that the sidebar offers without opening it. Each goes through the shared item model of the
/// project, which lives until the write ended; what fails or asks something is told in an alert over the window that
/// asked for the edit.
@MainActor
final class MacProjectEdits {

    // MARK: - Dependencies
    private let models: any ScreenModelFactory
    private let present: Present
    /// How long an edit waits for the project or its write; the shared layer answers from the device at once.
    private let patience: Duration

    /// Shows an alert over a window and answers whether the person confirmed it.
    typealias Present = @MainActor (MacAlert, NSWindow?) async -> Bool

    // MARK: - Properties
    private var running: [UUID: Task<Void, Never>] = [:]

    // MARK: - Init
    init(
        models: any ScreenModelFactory,
        patience: Duration = .seconds(20),
        present: @escaping Present = { await $0.present(over: $1) }
    ) {
        self.models = models
        self.patience = patience
        self.present = present
    }

    // MARK: - Methods
    /// Stops the edits that still run and closes what they ask: the session they belong to is over.
    func end() {
        running.values.forEach { $0.cancel() }
        running = [:]
    }

    /// `shown` is the title the person began to type over, passed when the project has another one by now.
    func rename(_ id: String, in spaceId: String?, to title: String, over shown: String? = nil) {
        edit(id, in: spaceId, .rename(title, shown: shown))
    }

    func setPinned(_ id: String, in spaceId: String?, _ isPinned: Bool) {
        edit(id, in: spaceId, .setFlag(propertyKey: "pinned", isOn: isPinned))
    }

    /// Sets the status, and for a closed one asks whether to close the active subprojects too.
    func setStatus(_ id: String, in spaceId: String?, _ key: String) {
        run(id, in: spaceId) { [self] model, window in
            let action = ItemAction.edit(.setChoices(propertyKey: "status", keys: [key]))
            guard let offer = await write(action, with: model, over: window)?.project?.closeOffer else { return }
            let message = String(localized: "project.closeOffer.message \(offer.count)", bundle: .module)
            let question = MacAlert(
                title: String(localized: "project.closeOffer.title", bundle: .module), message: message,
                confirm: String(localized: "project.closeOffer.confirm", bundle: .module),
                cancel: String(localized: "project.closeOffer.dismiss", bundle: .module)
            )
            let agreed = await present(question, window)
            guard !Task.isCancelled else { return }
            guard agreed else { return model.send(.project(.dismissCloseOffer)) }
            model.send(.project(.closeSubprojects))
            // A refused close keeps the offer, so only the end of the closing tells that it is over.
            let ended = await reached(of: model, over: window, isSent: true) { $0.project?.closing != true }
            if let failure = ended?.writeFailure { await tell(failure.kind, over: window) }
        }
    }

    /// Moves the project to the trash after the person confirmed what goes with it.
    func trash(_ id: String, in spaceId: String?, title: String, share: @escaping @MainActor () -> Void) {
        let window = NSApp.keyWindow
        track { [self] in
            // A shared project ends for the others; until that is read, no item model is made.
            let shared = MacSharedProjectDeletion(models: models, present: present)
            guard await shared(id, title: title, over: window, share: share) == .ordinary else { return }
            guard let (model, state) = await opened(id, in: spaceId, over: window) else { return }
            guard state.phase == .content else { return await tell(state.failure, over: window) }
            model.send(.deletion(.request))
            guard let asked = await reached(of: model, over: window, where: { $0.deletion?.loading == false })?.deletion
            else { return model.send(.deletion(.cancel)) }
            if let failure = asked.failure { return await tell(failure.kind, over: window) }
            var message = String(
                format: String(localized: "project.trash.message", bundle: .module), locale: .current, title
            )
            if let subprojects = asked.impact?.subprojects, subprojects > 0 {
                message += "\n\n" + String(localized: "project.trash.subprojects \(subprojects)", bundle: .module)
            }
            let question = MacAlert(
                title: String(localized: "project.trash.title", bundle: .module), message: message,
                confirm: String(localized: "project.trash.confirm", bundle: .module),
                cancel: String(localized: "common.cancel", bundle: .module), isDestructive: true
            )
            let agreed = await present(question, window)
            guard !Task.isCancelled else { return }
            guard agreed else { return model.send(.deletion(.cancel)) }
            model.send(.deletion(.confirm))
            let ended = await reached(of: model, over: window, isSent: true) {
                $0.deleted || $0.deletion?.failure != nil
            }
            if let ended, !ended.deleted { await tell(ended.deletion?.failure?.kind, over: window) }
        }
    }
}

// MARK: - Running
private extension MacProjectEdits {

    func edit(_ id: String, in spaceId: String?, _ edit: ItemAction.Edit) {
        run(id, in: spaceId) { [self] model, window in _ = await write(.edit(edit), with: model, over: window) }
    }

    func run(
        _ id: String,
        in spaceId: String?,
        _ work: @escaping @MainActor (any ItemScreenModel, NSWindow?) async -> Void
    ) {
        let model = models.content(in: spaceId).makeItem(itemId: id, databaseKey: "projects")
        let window = NSApp.keyWindow
        track { [self] in
            guard let state = await reached(of: model, over: window, where: { $0.phase != .loading }) else { return }
            guard state.phase == .content else { return await tell(state.failure, over: window) }
            await work(model, window)
        }
    }

    /// Keeps the task of an edit until it ends, so that `end` cancels it.
    func track(_ work: @escaping @MainActor () async -> Void) {
        let edit = UUID()
        running[edit] = Task { [self] in
            defer { running[edit] = nil }
            await work()
        }
    }

    /// A new item model of the project once it was read; nil when it did not come in time or the edit ended.
    func opened(
        _ id: String,
        in spaceId: String?,
        over window: NSWindow?
    ) async -> (any ItemScreenModel, ItemState)? {
        let model = models.content(in: spaceId).makeItem(itemId: id, databaseKey: "projects")
        guard let state = await reached(of: model, over: window, where: { $0.phase != .loading }) else { return nil }
        return (model, state)
    }

    /// Sends `action` and answers the state once its write ended, nil when it failed, which the person is told.
    func write(_ action: ItemAction, with model: any ItemScreenModel, over window: NSWindow?) async -> ItemState? {
        model.send(action)
        // The model takes the action at once, so `saving` is up already unless there was nothing to write.
        let saved = await reached(of: model, over: window, isSent: true) { !$0.saving }
        guard let state = saved else { return nil }
        if let failure = state.writeFailure {
            await tell(failure.kind, over: window)
            return nil
        }
        return state
    }

    /// The first state that `matches`; nil when it did not come in time, which the person is told, or the edit ended.
    /// Silence is no failure: once the change `isSent` it may still go through, so it is waited for after the person
    /// was told, since letting go of the model would cancel it; before that nothing was changed.
    func reached(
        of model: any ItemScreenModel,
        over window: NSWindow?,
        isSent: Bool = false,
        where matches: @escaping @MainActor @Sendable (ItemState) -> Bool
    ) async -> ItemState? {
        let state = await next(of: model, within: patience, where: matches)
        guard state == nil, !Task.isCancelled else { return state }
        await tellUnanswered(isSent: isSent, over: window)
        guard isSent, !Task.isCancelled else { return nil }
        return await next(of: model, where: matches)
    }

    /// The first state of `model` that `matches`, the one it has now included; nil when `time` ran out before it or the
    /// edit ended.
    func next(
        of model: any ItemScreenModel,
        within time: Duration? = nil,
        where matches: @escaping @MainActor @Sendable (ItemState) -> Bool
    ) async -> ItemState? {
        if matches(model.state) { return model.state }
        let reading = Task { @MainActor () -> ItemState? in
            for await state in model.states() where matches(state) { return state }
            return nil
        }
        let timer = time.map { time in
            Task {
                try? await Task.sleep(for: time)
                reading.cancel()
            }
        }
        defer { timer?.cancel() }
        let state = await withTaskCancellationHandler { await reading.value } onCancel: { reading.cancel() }
        guard state == nil, !Task.isCancelled else { return state }
        // It may have come as the time ran out.
        return matches(model.state) ? model.state : nil
    }
}

// MARK: - Alerts
private extension MacProjectEdits {

    func tell(_ failure: FailureKind?, over window: NSWindow?) async {
        guard !Task.isCancelled else { return }
        let title = String(localized: "project.failed.title", bundle: .module)
        _ = await present(MacAlert(title: title, message: failure.macMessage), window)
    }

    func tellUnanswered(isSent: Bool, over window: NSWindow?) async {
        guard !Task.isCancelled else { return }
        let alert = isSent
            ? MacAlert(
                title: String(localized: "project.pending.title", bundle: .module),
                message: String(localized: "project.pending.message", bundle: .module)
            )
            : MacAlert(
                title: String(localized: "project.unanswered.title", bundle: .module),
                message: String(localized: "project.unanswered.message", bundle: .module)
            )
        _ = await present(alert, window)
    }
}
