import CoreKit
import SwiftUI

/// Asks, once a project was set to done or archived while projects below it are still active, whether to close those
/// too. Either answer is a button: "Close subprojects too" writes the project's new status on each of them, and "Just
/// this project" leaves them as they are. It is shown while the project is not being closed and only on the screen
/// that is on top (`isEnabled`), because the settings sheet where the status is set covers the project's screen.
struct CloseOfferAlert: ViewModifier {

    // MARK: - Dependencies
    let project: ProjectView?
    let isEnabled: Bool
    let send: (ItemAction) -> Void

    // MARK: - State
    /// A button answered the alert. It stays set until the shared state has taken the offer back, so that the alert is
    /// not brought up again by a render that comes before that. Both buttons send their own action, so the alert's
    /// dismissal sends nothing itself.
    @State private var answered = false

    // MARK: - Body
    func body(content: Content) -> some View {
        let shown = Self.isShown(isEnabled: isEnabled, project: project)
        return content
            .alert(
                Text("project.closeOffer.title", bundle: .module),
                isPresented: Binding(get: { shown && !answered }, set: { if !$0 { answered = true } }),
                presenting: project?.closeOffer
            ) { _ in
                Button { send(.project(.closeSubprojects)) } label: {
                    Text("project.closeOffer.confirm", bundle: .module)
                }
                .accessibilityIdentifier(CollectionsIdentifiers.closeOfferConfirm)
                Button(role: .cancel) { send(.project(.dismissCloseOffer)) } label: {
                    Text("project.closeOffer.dismiss", bundle: .module)
                }
                .accessibilityIdentifier(CollectionsIdentifiers.closeOfferDismiss)
            } message: { offer in
                Text(Self.message(for: offer))
            }
            .onChange(of: shown) { _, isShown in
                if !isShown { answered = false }
            }
    }

    // MARK: - Methods
    /// "3 subprojects below this project are still active."
    static func message(for offer: CloseOffer) -> String {
        String(localized: "project.closeOffer.message \(offer.count)", bundle: .module)
    }

    /// Whether the alert is up: the screen is on top, the project holds an offer and its subprojects are not being
    /// closed.
    static func isShown(isEnabled: Bool, project: ProjectView?) -> Bool {
        isEnabled && project?.closeOffer != nil && project?.closing == false
    }
}

// MARK: - View
extension View {

    func closeOfferAlert(
        _ project: ProjectView?,
        isEnabled: Bool = true,
        send: @escaping (ItemAction) -> Void
    ) -> some View {
        modifier(CloseOfferAlert(project: project, isEnabled: isEnabled, send: send))
    }
}
