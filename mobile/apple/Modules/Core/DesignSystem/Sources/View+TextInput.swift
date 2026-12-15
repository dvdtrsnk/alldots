import SwiftUI

/// What a text field holds, which decides the keyboard and the automatic corrections.
public enum TextInputKind {

    /// Free text that is not corrected or capitalized, such as a name of a server.
    case plain
    /// Prose, such as a title or a note: sentences are capitalized and spelling is corrected.
    case prose
    case email
    case url
}

// MARK: - Text input
extension View {

    /// Sets automatic capitalization and correction and picks the keyboard for `kind`; every kind but `prose` turns
    /// both off. A Mac has no on-screen keyboard and no capitalization, so only the correction applies there.
    public func textInput(_ kind: TextInputKind) -> some View {
        #if os(iOS)
            textInputAutocapitalization(kind == .prose ? .sentences : .never)
                .autocorrectionDisabled(kind != .prose)
                .keyboardType(Self.keyboard(for: kind))
        #else
            autocorrectionDisabled(kind != .prose)
        #endif
    }
}

#if os(iOS)
    private extension View {

        static func keyboard(for kind: TextInputKind) -> UIKeyboardType {
            switch kind {
            case .plain, .prose: .default
            case .email: .emailAddress
            case .url: .URL
            }
        }
    }
#endif
