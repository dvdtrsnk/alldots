@preconcurrency internal import SharedSDK

// MARK: - Choices
extension NewItemRepeat {

    /// The repeats a new item of `kind` can have, in the order a menu lists them.
    public static func choices(for kind: NewItemKind) -> [NewItemRepeat] {
        SharedSDK.NewItemRepeats.shared.of(kind: kind.shared).map(NewItemRepeat.init)
    }
}

// MARK: - NewItemRepeat
extension NewItemRepeat {

    init(_ repeatRule: SharedSDK.NewItemRepeat) {
        switch repeatRule {
        case .never: self = .never
        case .daily: self = .daily
        case .weekdays: self = .weekdays
        case .weekly: self = .weekly
        case .monthly: self = .monthly
        case .yearly: self = .yearly
        }
    }

    var shared: SharedSDK.NewItemRepeat {
        switch self {
        case .never: .never
        case .daily: .daily
        case .weekdays: .weekdays
        case .weekly: .weekly
        case .monthly: .monthly
        case .yearly: .yearly
        }
    }
}
