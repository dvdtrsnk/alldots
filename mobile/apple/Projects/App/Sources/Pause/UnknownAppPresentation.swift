import DesignSystem
import SwiftUI

/// Shows the unknown app screen as a sheet over a scene while `presenter` asks for it and this scene claimed it, which
/// it does while it is active; what the scene presented before closes, so the sheet is not held up by it.
struct UnknownAppPresentation: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var presenter: UnknownAppPresenter
    let closePresented: () -> Void

    // MARK: - State
    @State private var scene = UUID()
    @Environment(\.scenePhase)
    private var scenePhase

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .sheet(isPresented: shown) {
                UnknownAppScreen(appName: presenter.appName ?? "", close: presenter.dismiss)
            }
            .onChange(of: presenter.appName, initial: true) { claimWhenActive() }
            .onChange(of: scenePhase, initial: true) { claimWhenActive() }
    }
}

// MARK: - Private
private extension UnknownAppPresentation {

    var shown: Binding<Bool> {
        let presenter = presenter
        let scene = scene
        return Binding(
            get: { presenter.scene == scene },
            set: { shown in if !shown, presenter.scene == scene { presenter.dismiss() } }
        )
    }

    func claimWhenActive() {
        guard scenePhase == .active, presenter.appName != nil, presenter.scene == nil else { return }
        closePresented()
        presenter.claim(scene: scene)
    }
}
