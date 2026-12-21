import AppKit
import CoreKit
import MacKit

/// The edits of a project that the sidebar offers without opening it. Each goes through the shared item model of the
/// project, which lives until the write ended; what fails or asks something is told in an alert.
@MainActor
final class MacProjectEdits {

    // MARK: - Dependencies
    private let models: any ScreenModelFactory

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        self.models = models
    }

    // MARK: - Methods
    func rename(_ id: String, to title: String) { edit(id, .rename(title)) }

    func setPinned(_ id: String, _ isPinned: Bool) { edit(id, .setFlag(propertyKey: "pinned", isOn: isPinned)) }

    /// Sets the status, and for a closed one asks whether to close the active subprojects too.
    func setStatus(_ id: String, _ key: String) {
        run(id) { [self] model in
            guard let state = await write(.edit(.setChoices(propertyKey: "status", keys: [key])), with: model),
                  let offer = state.project?.closeOffer
            else { return }
            let format = String(localized: "project.closeOffer.message \(offer.count)", bundle: .module)
            let closes = ask(
                String(localized: "project.closeOffer.title", bundle: .module), format,
                confirm: String(localized: "project.closeOffer.confirm", bundle: .module),
                cancel: String(localized: "project.closeOffer.dismiss", bundle: .module)
            )
            guard closes else { return model.send(.project(.dismissCloseOffer)) }
            model.send(.project(.closeSubprojects))
            _ = await reached(of: model) { $0.project?.closing != true && $0.project?.closeOffer == nil }
        }
    }

    /// Moves the project to the trash after the person confirmed what goes with it.
    func trash(_ id: String, title: String) {
        run(id) { [self] model in
            model.send(.deletion(.request))
            guard let asked = await reached(of: model, where: { $0.deletion?.loading == false })?.deletion
            else { return }
            if asked.failure != nil { return tell(asked.failure?.kind) }
            var message = String(
                format: String(localized: "project.trash.message", bundle: .module), locale: .current, title
            )
            if let subprojects = asked.impact?.subprojects, subprojects > 0 {
                message += "\n\n" + String(localized: "project.trash.subprojects \(subprojects)", bundle: .module)
            }
            let confirmed = ask(
                String(localized: "project.trash.title", bundle: .module), message,
                confirm: String(localized: "project.trash.confirm", bundle: .module),
                cancel: String(localized: "common.cancel", bundle: .module), isDestructive: true
            )
            guard confirmed else { return model.send(.deletion(.cancel)) }
            model.send(.deletion(.confirm))
            let ended = await reached(of: model) { $0.deleted || $0.deletion?.failure != nil }
            if let ended, !ended.deleted { tell(ended.deletion?.failure?.kind) }
        }
    }
}

// MARK: - Running
private extension MacProjectEdits {

    /// How long an edit waits for the project or its write; the shared layer answers from the device at once.
    static var patience: Duration { .seconds(20) }

    func edit(_ id: String, _ edit: ItemAction.Edit) {
        run(id) { [self] model in _ = await write(.edit(edit), with: model) }
    }

    func run(_ id: String, _ work: @escaping @MainActor (any ItemScreenModel) async -> Void) {
        let model = models.makeItem(itemId: id, databaseKey: "projects")
        Task { [self] in
            guard let state = await reached(of: model, where: { $0.phase != .loading })
            else { return tell(.unavailable) }
            guard state.phase == .content else { return tell(state.failure) }
            await work(model)
        }
    }

    /// Sends `action` and answers the state once its write ended, nil when it failed, which the person is told.
    func write(_ action: ItemAction, with model: any ItemScreenModel) async -> ItemState? {
        model.send(action)
        // The model takes the action at once, so `saving` is up already unless there was nothing to write.
        guard let state = await reached(of: model, where: { !$0.saving }) else { return nil }
        if let failure = state.writeFailure {
            tell(failure.kind)
            return nil
        }
        return state
    }

    func reached(
        of model: any ItemScreenModel,
        where matches: @escaping @MainActor @Sendable (ItemState) -> Bool
    ) async -> ItemState? {
        if matches(model.state) { return model.state }
        let reading = Task { @MainActor () -> ItemState? in
            for await state in model.states() where matches(state) { return state }
            return nil
        }
        let timer = Task {
            try? await Task.sleep(for: Self.patience)
            reading.cancel()
        }
        defer { timer.cancel() }
        return await reading.value
    }
}

// MARK: - Alerts
extension MacProjectEdits {

    static func tell(_ title: String, _ message: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.runModal()
    }
}

// MARK: - Questions
private extension MacProjectEdits {

    func ask(_ title: String, _ message: String, confirm: String, cancel: String, isDestructive: Bool = false) -> Bool {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.addButton(withTitle: confirm).hasDestructiveAction = isDestructive
        alert.addButton(withTitle: cancel)
        return alert.runModal() == .alertFirstButtonReturn
    }

    func tell(_ failure: FailureKind?) {
        Self.tell(String(localized: "project.failed.title", bundle: .module), failure.macMessage)
    }
}
