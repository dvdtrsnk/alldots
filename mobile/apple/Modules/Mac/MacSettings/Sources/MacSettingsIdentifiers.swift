/// Accessibility identifiers of the area's elements. An element the iPhone app has too keeps its value.
enum MacSettingsIdentifiers {

    // Window
    static let window = "settings.window"
    static let sidebar = "settings.sidebar"
    static let sidebarPrefix = "settings.sidebar."
    static let back = "settings.back"

    // Profile and Semp
    static let profile = "profile.screen"
    static let password = "profile.password"
    static let signOut = "profile.signOut"
    static let semp = "settings.semp"
    static let language = "profile.language"

    // Invitations to projects
    static let projectInvitationsScreen = "projectInvitations.screen"

    // Internet accounts
    static let accounts = "internetAccounts.screen"
    static let accountRowPrefix = "internetAccounts.row."
    static let accountHistoryPrefix = "internetAccounts.history."
    static let accountSignInAgainPrefix = "internetAccounts.signInAgain."
    static let accountsAdd = "internetAccounts.add"
    static let accountsRefresh = "internetAccounts.refresh"
    static let addSheet = "internetAccounts.addSheet"
    static let addProviderPrefix = "internetAccounts.addSheet.provider."
    static let addBack = "internetAccounts.addSheet.back"
    static let addCancel = "internetAccounts.addSheet.cancel"
    static let addAddress = "internetAccounts.addSheet.address"
    static let addPassword = "internetAccounts.addSheet.password"
    static let addImap = "internetAccounts.addSheet.imap"
    static let addSmtp = "internetAccounts.addSheet.smtp"
    static let addCaldav = "internetAccounts.addSheet.caldav"
    static let addCalendars = "internetAccounts.addSheet.signIn.calendars"
    static let addSubmit = "internetAccounts.addSheet.submit"
    static let addOpenExisting = "internetAccounts.addSheet.openExisting"
    static let addFailure = "internetAccounts.addSheet.failure"

    // One internet account
    static let account = "internetAccount.screen"
    static let accountName = "internetAccount.name"
    static let accountMail = "internetAccount.mail"
    static let accountCalendars = "internetAccount.calendars"
    static let accountSyncNow = "internetAccount.syncNow"
    static let accountSignInAgain = "internetAccount.signInAgain"
    static let accountAllowCalendars = "internetAccount.allowCalendars"
    static let accountConnections = "internetAccount.connections"
    static let accountConfirmOff = "internetAccount.confirmOff"
    static let accountRemove = "internetAccount.remove"
    static let accountConfirmRemove = "internetAccount.confirmRemove"
    static let passwordSheet = "internetAccount.passwordSignIn"
    static let passwordSheetPassword = "internetAccount.passwordSignIn.password"
    static let passwordSheetUsername = "internetAccount.passwordSignIn.username"
    static let passwordSheetCancel = "internetAccount.passwordSignIn.cancel"
    static let passwordSheetSubmit = "internetAccount.passwordSignIn.submit"

    // Calendars
    static let calendars = "calendars.screen"
    static let calendarTogglePrefix = "calendars.toggle."
    static let calendarInfoPrefix = "calendars.info."
    static let calendarsAdd = "calendars.add"
    static let calendarsToggleAll = "calendars.toggleAll"
    static let calendarDetail = "calendars.detail"
    static let calendarName = "calendars.detail.name"
    static let calendarColorPrefix = "calendars.detail.color."
    static let calendarRemoteColor = "calendars.detail.remoteColor"
    static let calendarNotify = "calendars.detail.notify"
    static let calendarDone = "calendars.detail.done"
    static let calendarDelete = "calendars.detail.delete"

    // Notifications, appearance, modules, app blocking
    static let notifications = "notifications.screen"
    static let notificationSwitchPrefix = "notifications.switch."
    static let notificationProblems = "notifications.problems"
    static let notificationPermission = "notifications.permission"
    static let appearance = "appearance.screen"
    static let appearancePrefix = "appearance.scheme."
    static let vimMode = "appearance.vimMode"
    static let shortcuts = "shortcuts.screen"
    static let shortcutPrefix = "shortcuts.keys."
    static let shortcutResetPrefix = "shortcuts.reset."
    static let shortcutsResetAll = "shortcuts.resetAll"
    static let modules = "modules.screen"
    static let moduleSwitchPrefix = "modules.switch."
    static let moduleOpenPrefix = "modules.open."
    static let moduleConfirmOff = "modules.confirmOff"
    static let appBlocking = "appBlocking.screen"
    static let appBlockingLanding = "appBlocking.landing"
    static let appBlockingWait = "appBlocking.wait"
    static let appBlockingReturn = "appBlocking.return"
    static let appBlockingAllowSkip = "appBlocking.allowSkip"
    static let appBlockingStats = "appBlocking.stats"

    // Devices
    static let devices = "devices.screen"
    static let devicesCurrent = "devices.current"
    static let devicePrefix = "devices.device."
    static let devicesSignOutOthers = "devices.signOutOthers"
    static let devicesConfirm = "devices.confirm"

    // AI usage
    static let usage = "usage.screen"
    static let usagePeriodPrefix = "usage.period."
    static let usageTotal = "usage.total"
    static let usageChart = "usage.chart"

    // Trash
    static let trash = "trash.screen"
    static let trashTab = "trash.tab.picker"
    static let trashRowPrefix = "trash.row."
    static let trashRestorePrefix = "trash.restore."
    static let trashRestoreSelected = "trash.restoreSelected"
    static let trashNotice = "trash.toast"

    // About
    static let about = "settings.about"
    /// The version on the About page, whose clicks unlock the choice of the server in the production build.
    static let aboutVersion = "settings.about.version"
    static let serverPrefix = "serverEnvironment."
    static let serverConfirm = "serverEnvironment.confirm"
    static let serverSheet = "serverEnvironment.screen"
    static let serverDone = "serverEnvironment.done"

    // Sign-in
    static let login = "login.screen"
    static let loginEmail = "login.email"
    static let loginPassword = "login.password"
    static let loginSignIn = "login.signIn"
    static let loginForgot = "login.forgot"
    static let loginMessage = "login.message"
    static let loginProviderPrefix = "login.provider."
    static let reset = "passwordReset.screen"
    static let resetNewPassword = "passwordReset.newPassword"
    static let resetRepeat = "passwordReset.repeat"
    static let resetMessage = "passwordReset.message"
    static let resetDone = "passwordReset.done"
    static let resetCancel = "passwordReset.cancel"
    static let resetSubmit = "passwordReset.submit"
    static let resetSignIn = "passwordReset.signIn"
}
