import Combine
import MacShell

/// What a main window shows once someone is signed in: the model of its tabs, made from what was stored of the window
/// the last time.
@MainActor
final class MacWindowContent: ObservableObject {

    // MARK: - Published Properties
    @Published var model: MacWindowModel?
    /// The password-reset link whose form shows over this window.
    @Published var passwordReset: PasswordResetLink?

    // MARK: - Properties
    /// What to do once the window has its tabs: open the page of a clicked notification.
    var waiting: ((MacWindowModel) -> Void)?
    private var snapshot: MacWindowSnapshot?

    // MARK: - Init
    init(snapshot: MacWindowSnapshot?) {
        self.snapshot = snapshot
    }

    // MARK: - Methods
    func fill(shell: MacShellModel) {
        guard model == nil else { return }
        let model = snapshot.map { MacWindowModel(shell: shell, snapshot: $0) } ?? MacWindowModel(shell: shell)
        snapshot = nil
        self.model = model
        waiting?(model)
        waiting = nil
    }

    func empty() {
        model?.retire()
        model = nil
        snapshot = nil
        waiting = nil
    }
}
