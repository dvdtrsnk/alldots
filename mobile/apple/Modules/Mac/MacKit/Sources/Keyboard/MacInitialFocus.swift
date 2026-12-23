import SwiftUI

// MARK: - Focus
extension View {

    /// Gives this field the keyboard once it is shown: `.focused($isFocused).macInitialFocus($isFocused)`. SwiftUI
    /// drops a focus asked for before the field is in a window that can give it, so this goes on asking for
    /// most of a second.
    public func macInitialFocus(_ isFocused: FocusState<Bool>.Binding) -> some View {
        modifier(InitialFocus(isFocused: isFocused))
    }
}

/// A type of its own for the same reason as `StoreObservation`.
private struct InitialFocus: ViewModifier {

    let isFocused: FocusState<Bool>.Binding

    func body(content: Content) -> some View {
        content.task {
            for _ in 0..<40 where !isFocused.wrappedValue {
                isFocused.wrappedValue = true
                guard (try? await Task.sleep(for: .milliseconds(20))) != nil else { return }
            }
        }
    }
}
