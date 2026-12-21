@preconcurrency internal import SharedSDK

// MARK: - Binding
extension CoreKit.ItemBinding {

    init(_ binding: SharedSDK.ItemBinding) {
        self.init(
            state: binding.state.bindingState,
            member: binding.member.map(CoreKit.MemberView.init)
        )
    }
}

// MARK: - Binding state
extension SharedSDK.ItemBindingState {

    /// The Swift value of whether the event still follows the calendar, case by case, so that a new Kotlin case fails
    /// the build here.
    var bindingState: CoreKit.ItemBindingState {
        switch self {
        case .active: .active
        case .ended: .ended
        }
    }
}
