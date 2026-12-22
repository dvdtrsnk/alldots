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
        default: nil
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
    @Environment(\.macNavigator)
    private var navigator

    func body(content: Content) -> some View {
        content.environment(\.mailComposer, MailComposer { start, address in
            MailComposeWindows.shared.open(start, address: address, models: models, navigator: navigator)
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

    let start: MailComposeStart
    let models: any ScreenModelFactory
    @Environment(\.macNavigator)
    private var navigator
    @StateObject private var session = MailComposeSession()

    var body: some View {
        MailComposeView(
            start: start, models: models, session: session, onEscape: { navigator.endCreate() },
            close: { navigator.endCreate() }
        )
            .frame(maxWidth: .infinity)
            .frame(height: 460)
    }
}
