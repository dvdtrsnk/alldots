/// The shortcuts of App blocking the settings page adds to Shortcuts.
public enum AppBlockingShortcutKind: Sendable {

    /// The automation "App is opened", which pauses before the app that opened and leaves the apps to the person.
    case automatic
    /// The same automation with an action in which the person types an app's name and link, for an app the app does
    /// not recognise.
    case manual
}
