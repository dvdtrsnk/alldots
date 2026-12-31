@preconcurrency internal import SharedSDK

// MARK: - SempFile
extension SempFile {

    init(_ file: SharedSDK.SempFile) {
        let phase: SempFilePhase =
            switch file.phase {
            case .uploading: .uploading
            case .ready: .ready
            case .failed: .failed(file.problem.map(SempFileProblem.init) ?? .upload)
            }
        self.init(id: file.key, name: file.name, mimeType: file.mimeType, phase: phase)
    }
}

// MARK: - SempFileProblem
extension SempFileProblem {

    init(_ problem: SharedSDK.SempFileProblem) {
        switch problem {
        case .tooLarge: self = .tooLarge
        case .tooMany: self = .tooMany
        case .upload: self = .upload
        }
    }
}

// MARK: - Mentions
extension SempDraftMention {

    var shared: SharedSDK.SempDraftMention {
        SharedSDK.SempDraftMention(
            start: Int32(start),
            length: Int32(length),
            itemId: itemId,
            databaseId: databaseId,
            title: title
        )
    }
}

// MARK: - SempMentionState
extension SempMentionState {

    init(_ mention: SharedSDK.SempMentionState) {
        self.init(
            start: Int(mention.start),
            query: mention.query,
            isLoading: mention.loading,
            suggestions: mention.suggestions.map {
                SempMentionSuggestion(
                    itemId: $0.itemId,
                    databaseId: $0.databaseId,
                    databaseKey: $0.databaseKey,
                    kind: SempTargetKind($0.kind),
                    title: $0.title,
                    projectTitle: $0.projectTitle
                )
            },
            isFailed: mention.failed
        )
    }
}

// MARK: - SempEntryMention
extension SempEntryMention {

    init(_ mention: SharedSDK.SempEntryMention) {
        self.init(
            start: Int(mention.start),
            length: Int(mention.length),
            itemId: mention.itemId,
            databaseKey: mention.databaseKey
        )
    }
}

// MARK: - SempUndo
extension SempUndo {

    init(_ undo: SharedSDK.SempUndo) {
        let phase: SempUndoPhase =
            switch undo.phase {
            case .available: .available
            case .undoing: .undoing
            case .undone: .undone
            }
        self.init(phase: phase, conflicts: Int(undo.conflicts))
    }
}
