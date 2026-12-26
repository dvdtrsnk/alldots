@preconcurrency internal import SharedSDK

extension CoreKit.SharedRecord {

    init(_ record: SharedSDK.SharedRecord) {
        self.init(userId: record.userId, displayName: record.displayName, mine: record.mine, canRemove: record.canRemove)
    }
}

extension CoreKit.BringKind {

    /// Case by case, so that a new Kotlin case fails the build here.
    init(_ kind: SharedSDK.BringKind) {
        switch kind {
        case .person: self = .person
        case .company: self = .company
        case .healthRecord: self = .healthRecord
        }
    }
}

extension CoreKit.BringPhase {

    init(_ phase: SharedSDK.BringPhase) {
        switch phase {
        case .asking: self = .asking
        case .bringing: self = .bringing
        case .failed: self = .failed
        }
    }
}

extension CoreKit.BringQuestion {

    init(_ question: SharedSDK.BringQuestion) {
        self.init(
            name: question.name,
            kind: CoreKit.BringKind(question.kind),
            hasNotes: question.hasNotes,
            companies: Int(question.companies),
            files: Int(question.files),
            phase: CoreKit.BringPhase(question.phase)
        )
    }
}

extension CoreKit.RecordTakeOut {

    init(_ question: SharedSDK.RecordTakeOut) {
        self.init(projectName: question.projectName, others: question.others)
    }
}
