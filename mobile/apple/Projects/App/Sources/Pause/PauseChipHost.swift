import CoreKit
import DesignSystem
import SwiftUI

/// The pause strip of a signed-in scene, a banner between the sync banner and the tabs. It claims the process's pause
/// while the scene is active and nothing covers the window, closes what is presented over the scene, opens the page
/// the person chose and shows the strip until the pause ends. The strip pushes the tabs down rather than floating over
/// them, so it never covers a navigation bar, the Semp bubble (at the bottom, in a window of its own) or the wake
/// guard, which covers this view as it does every other.
struct PauseChipHost: View {

    // MARK: - Dependencies
    @ObservedObject var presenter: AppPausePresenter
    let composition: AppComposition

    // MARK: - State
    @State private var scene = UUID()
    /// What the strip shows, kept while it leaves so that the person sees go what was there.
    @State private var shown: Shown?
    @Environment(\.scenePhase)
    private var scenePhase
    @Environment(\.isWindowGuarded)
    private var isWindowGuarded
    @Environment(\.openURL)
    private var openURL

    // MARK: - Body
    var body: some View {
        TopBanner(
            isPresented: current != nil,
            isSwipeable: true,
            plain: AnyShapeStyle(Theme.Colors.card),
            onDismiss: { presenter.stay(sessionId: shown?.sessionId) },
            onGone: { if current == nil { shown = nil } },
            content: { dismiss in
                if let shown {
                    PauseStrip(
                        appName: shown.appName,
                        opening: shown.opening,
                        timer: shown.timer,
                        phase: shown.phase,
                        allowSkip: shown.allowSkip,
                        open: openTarget,
                        close: dismiss
                    )
                }
            }
        )
        .onChange(of: current, initial: true) { _, new in
            if let new { shown = new }
        }
        .onChange(of: presenter.session?.id, initial: true) { claimWhenActive() }
        .onChange(of: presenter.scene) { claimWhenActive() }
        .onChange(of: scenePhase, initial: true) { claimWhenActive() }
        .onChange(of: isWindowGuarded) { claimWhenActive() }
        .onDisappear { presenter.release(scene: scene) }
    }
}

// MARK: - Shown
private extension PauseChipHost {

    struct Shown: Equatable {
        let sessionId: AppPausePresenter.Session.ID
        let appName: String
        let opening: AppPausePresenter.Opening
        let timer: PauseTimer
        let phase: PauseTimer.Phase
        let allowSkip: Bool
    }

    /// The strip of this scene while it has one.
    var current: Shown? {
        guard let session = presenter.session, presenter.scene == scene, let timer = session.timer, !isWindowGuarded
        else { return nil }
        return Shown(
            sessionId: session.id,
            appName: session.appName,
            opening: session.opening,
            timer: timer,
            phase: presenter.phase,
            allowSkip: session.allowSkip
        )
    }
}

// MARK: - Private
private extension PauseChipHost {

    func claimWhenActive() {
        guard presenter.session != nil, scenePhase == .active, !isWindowGuarded else { return }
        guard let page = presenter.claim(scene: scene) else { return }
        composition.sempChat.dismiss()
        composition.navigation.dismissAllPresented()
        composition.navigation.select(page.tab)
    }

    func openTarget() {
        // The presenter opens its window of grace before this opens the app, which is what starts the next pause.
        AppLinkOpening.open(presenter.open()) { link, accepted in openURL(link, completion: accepted) }
    }
}

// MARK: - Landing page
extension AppBlockingLandingPage {

    /// The tab the page is.
    var tab: AppTab {
        switch self {
        case .overview: .overview
        case .calendar: .calendar
        case .journal: .journal
        }
    }
}
