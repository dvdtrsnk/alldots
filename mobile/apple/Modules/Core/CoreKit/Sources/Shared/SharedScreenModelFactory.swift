import Foundation
@preconcurrency internal import SharedSDK

/// Creates the screen models from one Kotlin `HomeSDK`, which owns the data of one app scene.
@MainActor
public final class SharedScreenModelFactory {

    // MARK: - Types
    /// Where the session of the signed-in person, the id of this device's push subscription, the kept mail thread
    /// lists, the kept offline data and the chosen deployment are kept.
    public enum SessionStore: Sendable {
        /// The Keychain of the device, so the person stays signed in across launches; the subscription id and the
        /// chosen deployment live in the user defaults, the mail thread lists in the app's caches directory and the
        /// offline data in `Application Support/Offline`.
        case keychain
        /// The memory of this process only, with no mail thread lists and no offline data kept, and production as the
        /// deployment. Tests use it, so that a session, a list or a deployment another build stored on the same device
        /// never reaches them.
        case memory

        /// The store this process was launched for: `memory` for the host of the unit tests, else `keychain`.
        public static var launched: SessionStore {
            UITestLaunch.current.usesMemoryStore ? .memory : .keychain
        }
    }

    // MARK: - Dependencies
    let sdk: SharedSDK.HomeSDK
    /// Semp with what this window keeps for itself.
    let semp: SharedSDK.SempSDK
    /// Whether this is the factory of one window that shows the overview all the time.
    private let isOfWindow: Bool
    private let undo: SharedUndoModel

    // MARK: - Init
    /// `deviceServices` are the process's, which every scene's factory is given by the owner of the process's
    /// notifications; a factory creates none of its own.
    public init(sessionStore: SessionStore = .launched, deviceServices: DeviceServices) {
        if sessionStore == .keychain { _ = UITestLaunch.endedStoredSession }
        let storage: any SharedSDK.SessionStorage = switch sessionStore {
        case .keychain: KeychainSessionStorage()
        case .memory: SharedSDK.InMemorySessionStorage()
        }
        let subscriptions: any SharedSDK.PushSubscriptionStorage = switch sessionStore {
        case .keychain: DefaultsPushSubscriptionStorage()
        case .memory: SharedSDK.InMemoryPushSubscriptionStorage()
        }
        let cacheDirectory: String? = switch sessionStore {
        case .keychain: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.path
        case .memory: nil
        }
        let environments: any SharedSDK.ServerEnvironmentStorage = switch sessionStore {
        case .keychain: DefaultsServerEnvironmentStorage()
        case .memory: SharedSDK.InMemoryServerEnvironmentStorage()
        }
        // Tests use the memory store and must not meet a preview that the build running them happens to carry.
        // The address is looked up when the first request goes to the preview, off the main thread.
        let previewServerUrl: (@Sendable () -> String)? = switch sessionStore {
        case .keychain: PreviewConfiguration.current.map { built in
            { @Sendable in (PreviewConfiguration.reachable ?? built).serverURL }
        }
        case .memory: nil
        }
        let dataDirectory: String? = switch sessionStore {
        case .keychain: OfflineDirectory.path()
        case .memory: nil
        }
        sdk = SharedSDK.HomeSDK(
            sessionStorage: storage,
            device: DeviceIdentity.current(),
            microphone: deviceServices.microphone,
            player: DeviceAudioPlayer(),
            pushSubscriptions: subscriptions,
            cacheDirectory: cacheDirectory,
            dataDirectory: dataDirectory,
            wake: deviceServices.wake,
            sleepAlarms: deviceServices.sleepAlarms,
            debugAlarms: deviceServices.debugAlarms,
            serverEnvironments: environments,
            previewServerUrl: previewServerUrl,
            endsRefusedSession: true
        )
        semp = sdk.semp
        isOfWindow = false
        undo = SharedUndoModel(sdk.undo)
    }

    private init(windowOf other: SharedScreenModelFactory) {
        sdk = other.sdk
        semp = other.sdk.semp.forWindow()
        isOfWindow = true
        undo = other.undo
    }
}

// MARK: - Protocol conformance
extension SharedScreenModelFactory: ScreenModelFactory {

    public func forWindow() -> any ScreenModelFactory {
        SharedScreenModelFactory(windowOf: self)
    }

    public func startLiveUpdates() {
        sdk.sync.start()
    }

    public func stopLiveUpdates() {
        sdk.sync.stop()
    }

    public func makeSyncStatus() -> any SyncStatusScreenModel {
        SharedSyncStatusScreenModel(sdk.sync.statusViewModel())
    }

    public func makeUndo() -> any UndoModel {
        undo
    }

    public func makeSession() -> any SessionScreenModel {
        SharedSessionScreenModel(sdk.sessionViewModel())
    }

    public func makeLogin() -> any LoginScreenModel {
        SharedLoginScreenModel(sdk.loginViewModel())
    }

    public func makeServerEnvironment() -> any ServerEnvironmentScreenModel {
        SharedServerEnvironmentScreenModel(sdk.serverEnvironment.viewModel())
    }

    public func makePasswordReset(serverUrl: String, token: String) -> any PasswordResetScreenModel {
        SharedPasswordResetScreenModel(sdk.passwordReset.viewModel(serverUrl: serverUrl, token: token))
    }

    public func makeOverview() -> any OverviewScreenModel {
        SharedOverviewScreenModel(sdk.overviewViewModel(lasting: isOfWindow))
    }

    public func makeSearch() -> any SearchScreenModel {
        SharedSearchScreenModel(sdk.searchViewModel())
    }

    public func makeTasks(start: TasksStart) -> any TasksScreenModel {
        SharedTasksScreenModel(
            sdk.tasksViewModel(today: { IsoDay.today() }, start: SharedTasksScreenModel.start(start))
        )
    }

    public func makeItemDetails(kind: ItemKind, itemId: String) -> any ItemDetailsScreenModel {
        SharedItemDetailsScreenModel(sdk.itemDetailsViewModel(kind: kind.shared, itemId: itemId))
    }

    public func makeInviteePicker(invitesByMail: Bool) -> any InviteePickerScreenModel {
        SharedInviteePickerScreenModel(sdk.invitees.pickerViewModel(invitesByMail: invitesByMail))
    }

    // Journal slice
    public func makeJournal(initialDay: String) -> any JournalScreenModel {
        SharedJournalScreenModel(sdk.journal.journalViewModel(initialDay: initialDay))
    }

    public func pagePath(itemId: String) async -> [NoteEditorPathStep]? {
        // Only a cancelled read throws.
        let path = try? await sdk.noteEditor.pagePath(itemId: itemId)
        return path?.map(NoteEditorPathStep.init)
    }

    public func makeNoteEditor(source: NoteEditorSource) -> any NoteEditorScreenModel {
        SharedNoteEditorScreenModel(
            sdk.noteEditor.noteEditorViewModel(source: SharedNoteEditorScreenModel.source(source))
        )
    }

    public func makeInboxCapture() -> any InboxCaptureScreenModel {
        SharedInboxCaptureScreenModel(sdk.journal.inboxCaptureViewModel())
    }

    public func makeCalendarAgenda(from day: String) -> any CalendarAgendaScreenModel {
        SharedCalendarAgendaScreenModel(sdk.calendar.calendarAgendaViewModel(from: day))
    }

    public func makeSleep(night: String?, startOnNight: Bool) -> any SleepScreenModel {
        SharedSleepScreenModel(sdk.sleep.sleepViewModel(night: night, startOnNight: startOnNight))
    }

    public func makeWakeSettings() -> any WakeSettingsScreenModel {
        SharedWakeSettingsScreenModel(sdk.sleep.wakeSettingsViewModel())
    }

    public func makeWakeGuard() -> any WakeGuardScreenModel {
        SharedWakeGuardScreenModel(sdk.sleep.wakeGuardViewModel())
    }

    public func makeDebugAlarms() -> any DebugAlarmScreenModel {
        SharedDebugAlarmScreenModel(sdk.debugAlarmViewModel())
    }

    // Calendar slice
    public func makeCalendar(initialDay: String) -> any CalendarScreenModel {
        SharedCalendarScreenModel(sdk.calendar.calendarViewModel(initialDay: initialDay))
    }

    public func makeCalendarList() -> any CalendarListScreenModel {
        SharedCalendarListScreenModel(sdk.calendar.calendarListViewModel())
    }

    public func makeInvitations() -> any InvitationsScreenModel {
        SharedInvitationsScreenModel(sdk.calendar.invitationsViewModel())
    }

    public func makeNewItem(day: String) -> any NewItemScreenModel {
        SharedNewItemScreenModel(sdk.calendar.itemFormViewModel(day: day))
    }
}
