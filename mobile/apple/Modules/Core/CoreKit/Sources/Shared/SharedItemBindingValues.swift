@preconcurrency internal import SharedSDK

// MARK: - Binding
extension CoreKit.ItemBinding {

    init(_ binding: SharedSDK.ItemBinding) {
        self.init(
            role: binding.role.bindingRole,
            member: binding.member.map(CoreKit.MemberView.init)
        )
    }
}

// MARK: - Binding role
extension SharedSDK.ItemBindingRole {

    /// The Swift value of what the calendar is to the event, case by case, so that a new Kotlin case fails the build
    /// here.
    var bindingRole: CoreKit.ItemBindingRole {
        switch self {
        case .sourceOfTruth: .sourceOfTruth
        case .observer: .observer
        case .attendee: .attendee
        }
    }
}
