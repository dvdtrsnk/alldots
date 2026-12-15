import SwiftUI

// MARK: - Collection search navigation
extension View {

    /// On iPhone search replaces the navigation bar; on Mac the window keeps its toolbar.
    public func collectionSearchNavigationHidden(_ hidden: Bool) -> some View {
        #if os(iOS)
            toolbar(hidden ? .hidden : .automatic, for: .navigationBar)
                .toolbar(hidden ? .hidden : .automatic, for: .tabBar)
        #else
            self
        #endif
    }

    /// Reports how far the keyboard rises above the window's bottom safe area, with the duration of its animation.
    public func onCollectionKeyboardLift(_ changed: @escaping (CGFloat, TimeInterval) -> Void) -> some View {
        #if os(iOS)
            let name = UIResponder.keyboardWillChangeFrameNotification
            let frameChanges = NotificationCenter.default.publisher(for: name)
            return onReceive(frameChanges) { note in
                let info = note.userInfo
                guard let frame = (info?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else {
                    return
                }
                let duration = (info?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double) ?? 0.25
                let window = UIApplication.shared.connectedScenes
                    .compactMap { ($0 as? UIWindowScene)?.keyWindow }
                    .first
                let screenBottom = window?.bounds.height ?? frame.maxY
                let safeBottom = window?.safeAreaInsets.bottom ?? 0
                changed(max(0, screenBottom - frame.minY - safeBottom), duration)
            }
        #else
            self
        #endif
    }

    /// Tracks keyboard presentation so search can restore its navigation after keyboard dismissal.
    public func onCollectionKeyboardVisibilityChange(_ changed: @escaping (Bool) -> Void) -> some View {
        #if os(iOS)
            onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                changed(true)
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in
                changed(false)
            }
        #else
            self
        #endif
    }

}
