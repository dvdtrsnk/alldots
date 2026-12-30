import CoreKit
import MacKit
import SwiftUI

/// The Mail area: the mail, one conversation, the editor of a message and the mail signals of a project.
public enum MacMailPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .mail(let start, let title):
            page(MailPage(place: MailPlace(start: start, title: title), models: models), models)
        case .mailThread(let id): page(MailThreadPage(threadId: id, models: models), models)
        case .mailCompose(let start): page(MailComposeTab(start: start, models: models), models)
        case .projectMailSignals(let id): page(MailSignalsPage(projectId: id, models: models), models)
        case .projectMail(let projectId, let spaceId, let thread):
            page(ProjectMailPage(
                projectId: projectId, spaceId: spaceId, thread: thread, models: models.makeSpace(spaceId: spaceId)
            ), models)
        case .start, .inbox, .journal, .calendar, .invitations, .tasks, .item, .meeting, .collection,
             .collectionItem, .note, .semp, .projectAgent, .aiChanges, .habits, .habit, .sleep, .recordings,
             .transcript, .trash, .settings, .pending: nil
        }
    }

    public static func quickCreate(_ what: MacQuickCreate, models: any ScreenModelFactory) -> AnyView? {
        guard case .mail(let start) = what else { return nil }
        return AnyView(MailComposePanel(start: start, models: models))
    }

    private static func page(_ page: some View, _ models: any ScreenModelFactory) -> AnyView {
        AnyView(page.modifier(MailComposerProvider(models: models)))
    }
}

/// Lets the pages of the mail open the editor of a message in a window of its own.
private struct MailComposerProvider: ViewModifier {

    let models: any ScreenModelFactory

    func body(content: Content) -> some View {
        content.environment(\.mailComposer, MailComposer { start, letter in
            MailComposeWindows.shared.open(start, letter: letter, models: models)
        })
    }
}

private struct MailComposeTab: View {

    let start: MailComposeStart
    let models: any ScreenModelFactory
    @Environment(\.macNavigator)
    private var navigator

    var body: some View {
        MailComposePage(start: start, models: models) { navigator.leave() }
    }
}

private struct MailComposePanel: View {

    @StateObject private var composition: MailComposition
    @StateObject private var session = MailComposeSession()
    @Environment(\.macNavigator)
    private var navigator

    init(start: MailComposeStart, models: any ScreenModelFactory) {
        _composition = StateObject(
            wrappedValue: MailComposeWindows.shared.following(MailComposition(start: start, models: models))
        )
    }

    var body: some View {
        MailComposeView(
            composition: composition, session: session, onEscape: { navigator.endCreate() },
            close: { navigator.endCreate() }
        )
        .frame(maxWidth: .infinity)
        .frame(height: 460)
    }
}
