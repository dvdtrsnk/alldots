@preconcurrency internal import SharedSDK

// MARK: - ItemHistoryEntry
extension ItemHistoryEntry {

    init(_ entry: SharedSDK.ItemHistoryEntry) {
        self.init(
            kind: ItemHistoryKind(entry.kind),
            day: entry.day,
            otherDay: entry.otherDay,
            time: entry.time,
            eventName: entry.eventName
        )
    }
}

// MARK: - ItemHistoryKind
extension ItemHistoryKind {

    init(_ kind: SharedSDK.ItemHistoryKind) {
        switch kind {
        case .planned: self = .planned
        case .notDone: self = .notDone
        case .dateChanged: self = .dateChanged
        case .timeChanged: self = .timeChanged
        case .reopened: self = .reopened
        case .hosted: self = .hosted
        case .unhosted: self = .unhosted
        case .done: self = .done
        case .wontDo: self = .wontDo
        }
    }
}
