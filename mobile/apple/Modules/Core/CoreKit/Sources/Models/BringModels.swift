/// A health record shown in a shared project, which nobody changes there: whose it is, whether it is the person's own
/// and whether they may take it out of the project. A file or subpage of the record says the same.
public struct SharedRecord: Equatable, Sendable {

    public let userId: String
    public let displayName: String?
    public let mine: Bool
    public let canRemove: Bool

    public init(userId: String, displayName: String?, mine: Bool, canRemove: Bool) {
        self.userId = userId
        self.displayName = displayName
        self.mine = mine
        self.canRemove = canRemove
    }
}

/// What of the person's own is asked about before it is brought into a shared project.
public enum BringKind: CaseIterable, Equatable, Sendable {

    case person, company, healthRecord
}

public enum BringPhase: CaseIterable, Equatable, Sendable {

    case asking, bringing, failed
}

/// The question before the person's own item `name` is brought into a shared project, where every member sees it
/// whole: with its notes when `hasNotes`, with `companies` companies of a person and `files` files of a health record.
public struct BringQuestion: Equatable, Sendable {

    public let name: String
    public let kind: BringKind
    public let hasNotes: Bool
    public let companies: Int
    public let files: Int
    public let phase: BringPhase

    public init(name: String, kind: BringKind, hasNotes: Bool, companies: Int, files: Int, phase: BringPhase) {
        self.name = name
        self.kind = kind
        self.hasNotes = hasNotes
        self.companies = companies
        self.files = files
        self.phase = phase
    }
}

/// The question before a health record is taken out of the project `projectName` for everybody; `others` when it is
/// another member's record.
public struct RecordTakeOut: Equatable, Sendable {

    public let projectName: String
    public let others: Bool

    public init(projectName: String, others: Bool) {
        self.projectName = projectName
        self.others = others
    }
}
