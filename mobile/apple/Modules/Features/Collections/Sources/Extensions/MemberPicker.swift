import SwiftUI

/// Builds the screen that picks members of the space: it receives the user ids chosen now and calls `confirmed` with
/// the ones the person chose. The app supplies it, because the picker belongs to another feature.
typealias MemberPickerBuilder = @MainActor (_ chosen: [String], _ confirmed: @escaping @MainActor ([String]) -> Void)
    -> AnyView

// MARK: - Environment
extension EnvironmentValues {

    @Entry var memberPicker: MemberPickerBuilder = { _, _ in AnyView(EmptyView()) }
}
