@preconcurrency internal import SharedSDK

// MARK: - Refusals
extension SharedSDK.ProjectSharingRefusal {

    /// The Swift value of the reason the server gave, case by case, so that a new Kotlin case fails the build here.
    var refusal: CoreKit.ProjectSharingRefusal {
        switch self {
        case .notFound: .notFound
        case .ownerRequired: .ownerRequired
        case .ownerCannotLeave: .ownerCannotLeave
        case .memberIsOwner: .memberIsOwner
        case .rateLimited: .rateLimited
        case .validationFailed: .validationFailed
        case .notShareable: .notShareable
        case .transferRunning: .transferRunning
        case .alreadyShared: .alreadyShared
        case .notShared: .notShared
        }
    }
}

// MARK: - Failures
extension CoreKit.ProjectSharingFailure {

    init(_ failure: SharedSDK.ProjectSharingFailure) {
        self.init(kind: failure.kind.map(CoreKit.FailureKind.init), refusal: failure.refusal?.refusal)
    }
}

// MARK: - Transfers
extension SharedSDK.ProjectSharingBlock {

    var block: CoreKit.ProjectSharingBlock {
        switch self {
        case .transferRunning: .transferRunning
        case .systemProject: .systemProject
        case .partOfShared: .partOfShared
        case .accountInactive: .accountInactive
        case .eventsNotSaved: .eventsNotSaved
        case .calendarSignIn: .calendarSignIn
        }
    }
}

extension SharedSDK.ProjectTransferObstacle {

    var obstacle: CoreKit.ProjectTransferObstacle {
        switch self {
        case .eventsNotSaved: .eventsNotSaved
        case .calendarSignIn: .calendarSignIn
        case .storageFull: .storageFull
        }
    }
}

extension CoreKit.BlockingEvent {

    init(_ event: SharedSDK.BlockingEvent) {
        self.init(id: event.id, name: event.name, date: event.date, account: event.account)
    }
}

extension SharedSDK.ProjectTransferDirection {

    var direction: CoreKit.ProjectTransferDirection {
        switch self {
        case .share: .share
        case .return: .return
        }
    }
}

extension CoreKit.ProjectTransferProgress {

    init(_ progress: SharedSDK.ProjectTransferProgress) {
        self.init(bytesDone: progress.bytesDone, bytesTotal: progress.bytesTotal)
    }
}

// MARK: - Invitees
extension CoreKit.ProjectInvitee {

    init(_ invitee: SharedSDK.ProjectInvitee) {
        self.init(email: invitee.email, role: invitee.role.role)
    }

    /// The Kotlin value of the person to invite.
    var shared: SharedSDK.ProjectInvitee {
        SharedSDK.ProjectInvitee(email: email, role: role.shared)
    }
}

// MARK: - Contents
extension CoreKit.ProjectSharingContents {

    init(_ contents: SharedSDK.ProjectSharingContents) {
        self.init(
            shared: CoreKit.ProjectSharedParts(contents.shared),
            copied: CoreKit.ProjectCopiedParts(
                people: Int(contents.copied.people),
                companies: Int(contents.copied.companies),
                healthRecords: Int(contents.copied.healthRecords)
            ),
            staysYours: CoreKit.ProjectKeptParts(contents.staysYours),
            notShared: CoreKit.ProjectUnsharedParts(contents.notShared),
            connectedCalendarEvents: Int(contents.connectedCalendarEvents)
        )
    }
}

extension CoreKit.ProjectSharedParts {

    init(_ parts: SharedSDK.ProjectSharedParts) {
        self.init(
            subprojects: Int(parts.subprojects),
            tasks: Int(parts.tasks),
            pages: Int(parts.pages),
            files: Int(parts.files),
            fileBytes: parts.fileBytes,
            events: Int(parts.events),
            recordings: Int(parts.recordings),
            transcripts: Int(parts.transcripts),
            databases: Int(parts.databases),
            heartbeats: Int(parts.heartbeats),
            mailThreads: Int(parts.mailThreads),
            lockedEvents: Int(parts.lockedEvents),
            hasAgentInstructions: parts.hasAgentInstructions
        )
    }
}

extension CoreKit.ProjectKeptParts {

    init(_ parts: SharedSDK.ProjectKeptParts) {
        self.init(
            links: parts.links.map {
                CoreKit.ProjectKeptLinks(
                    databaseKey: $0.databaseKey,
                    databaseName: $0.databaseName,
                    count: Int($0.count)
                )
            },
            trashedItems: Int(parts.trashedItems),
            hasOlderPageVersions: parts.hasOlderPageVersions,
            agentRuns: Int(parts.agentRuns),
            mcpTools: Int(parts.mcpTools)
        )
    }
}

extension CoreKit.ProjectUnsharedParts {

    init(_ parts: SharedSDK.ProjectUnsharedParts) {
        self.init(
            sharedSubprojects: parts.sharedSubprojects.map {
                CoreKit.ProjectSharedApart(projectId: $0.projectId, name: $0.name)
            }
        )
    }
}
