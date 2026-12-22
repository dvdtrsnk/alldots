import SwiftUI

/// Keeps the keyboard up while editing moves from one block's editor to the next one's. The editor being left is
/// removed from the screen before the next takes the focus, and with no editor holding it the keyboard would go down
/// and come up again; a hidden field takes the focus in between, in the same turn, and lets go as soon as the next
/// editor has taken it.
@MainActor
final class NoteKeyboardHold {

    // MARK: - Dependencies
    private let window: Duration

    // MARK: - State
    #if canImport(UIKit)
    fileprivate weak var field: UITextField?
    #endif
    private var release: Task<Void, Never>?
    /// Set while the hidden field refuses to give up the keyboard to anything but an editor taking the focus.
    fileprivate private(set) var isPinned = false

    // MARK: - Init
    init(window: Duration = .milliseconds(600)) {
        self.window = window
    }

    isolated deinit {
        release?.cancel()
    }

    // MARK: - Methods
    /// Editing is about to move to another block: the hidden field takes the keyboard before the editor in use is
    /// replaced, so that no turn of the run loop ends with no field holding it.
    func holdForMove() {
        hold()
    }

    private func hold() {
        #if canImport(UIKit)
        guard let field, field.window != nil else { return }
        isPinned = true
        field.becomeFirstResponder()
        release?.cancel()
        release = Task { [weak self] in
            try? await Task.sleep(for: self?.window ?? .milliseconds(600))
            guard !Task.isCancelled else { return }
            self?.letGo()
            self?.field?.resignFirstResponder()
        }
        #endif
    }

    /// An editor is about to take the focus: the hidden field may lose it now.
    func letGo() {
        isPinned = false
    }

    /// Whether the hidden field holds the keyboard now.
    var isHolding: Bool {
        #if canImport(UIKit)
        field?.isFirstResponder ?? false
        #else
        false
        #endif
    }
}

// MARK: - Environment
private struct NoteKeyboardHoldKey: EnvironmentKey {

    static let defaultValue: NoteKeyboardHold? = nil
}

// MARK: - Values
extension EnvironmentValues {

    var noteKeyboardHold: NoteKeyboardHold? {
        get { self[NoteKeyboardHoldKey.self] }
        set { self[NoteKeyboardHoldKey.self] = newValue }
    }
}

// MARK: - View
extension View {

    /// Keeps the keyboard up with `hold` while editing in the view moves from one of `viewModel`'s blocks to another.
    @MainActor
    func noteKeyboardHeld(by hold: NoteKeyboardHold, for viewModel: NoteEditorViewModel) -> some View {
        background { NoteKeyboardHoldField(hold: hold) }
            .environment(\.noteKeyboardHold, hold)
            .onAppear { viewModel.willMoveEditing = { hold.holdForMove() } }
    }
}

// MARK: - Field
/// The hidden field the keyboard is held with.
struct NoteKeyboardHoldField: View {

    let hold: NoteKeyboardHold

    var body: some View {
        #if canImport(UIKit)
        Representable(hold: hold).frame(width: 1, height: 1).opacity(0).accessibilityHidden(true)
        #else
        EmptyView()
        #endif
    }

    #if canImport(UIKit)
    private struct Representable: UIViewRepresentable {

        let hold: NoteKeyboardHold

        func makeCoordinator() -> Coordinator { Coordinator(hold: hold) }

        func makeUIView(context: Context) -> UITextField {
            let field = UITextField()
            field.delegate = context.coordinator
            field.autocorrectionType = .no
            field.inputAssistantItem.leadingBarButtonGroups = []
            field.inputAssistantItem.trailingBarButtonGroups = []
            hold.field = field
            return field
        }

        func updateUIView(_ field: UITextField, context: Context) {
            hold.field = field
        }

        /// Keeps the field from resigning while it holds the keyboard.
        @MainActor
        final class Coordinator: NSObject, UITextFieldDelegate {

            let hold: NoteKeyboardHold

            init(hold: NoteKeyboardHold) {
                self.hold = hold
            }

            func textFieldShouldEndEditing(_ textField: UITextField) -> Bool {
                !hold.isPinned
            }
        }
    }
    #endif
}
