import CoreKit
import MacKit
import SwiftUI
import WebKit

/// The body of one message, as tall as it is; the page around it scrolls. The web view runs no script of the message,
/// loads no address, keeps nothing on disk and hands every link to the browser.
struct MailBodyView: View {

    // MARK: - Dependencies
    let document: MailBodyDocument
    let openLink: (URL) -> Void

    // MARK: - State
    /// nil until the page is laid out, so that it does not jump from one height to another in view.
    @State private var height: CGFloat?

    // MARK: - Body
    var body: some View {
        MailWebViewHost(document: document, height: $height, openLink: openLink)
            .frame(height: height ?? 60)
            .opacity(height == nil ? 0 : 1)
    }
}

private struct MailWebViewHost: NSViewRepresentable {

    let document: MailBodyDocument
    @Binding var height: CGFloat?
    let openLink: (URL) -> Void

    func makeCoordinator() -> MailWebViewCoordinator { MailWebViewCoordinator() }

    func makeNSView(context: Context) -> MailWebView {
        let view = MailWebView.make(observer: context.coordinator)
        view.navigationDelegate = context.coordinator
        return view
    }

    func updateNSView(_ view: MailWebView, context: Context) {
        context.coordinator.onHeight = { new in if height != new { height = new } }
        context.coordinator.openLink = openLink
        guard context.coordinator.shown != document else { return }
        context.coordinator.shown = document
        view.loadHTMLString(document.page, baseURL: nil)
    }

    static func dismantleNSView(_ view: MailWebView, coordinator: MailWebViewCoordinator) {
        view.configuration.userContentController.removeAllScriptMessageHandlers()
        view.stopLoading()
    }
}

// MARK: - Coordinator
/// Keeps the page to the one document it was given and learns how tall it is.
@MainActor
final class MailWebViewCoordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {

    // MARK: - Properties
    var shown: MailBodyDocument?
    var onHeight: (CGFloat) -> Void = { _ in }
    var openLink: (URL) -> Void = { _ in }

    // MARK: - WKNavigationDelegate
    func webView(
        _ webView: WKWebView,
        decidePolicyFor action: WKNavigationAction
    ) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if action.navigationType == .linkActivated {
            if url.isOpenable { openLink(url) }
            return .cancel
        }
        return url.absoluteString == "about:blank" ? .allow : .cancel
    }

    // MARK: - WKScriptMessageHandler
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let layout = message.body as? [String: Any], let height = layout["height"] as? Double else { return }
        (message.webView as? MailWebView)?.scrollsSideways = layout["isWide"] as? Bool ?? false
        onHeight(max(CGFloat(height), 1))
    }
}

// MARK: - Web view
/// A web view that is part of a page: it leaves vertical scrolling to the page around it.
final class MailWebView: WKWebView, MacReadOnlyText {

    // MARK: - Properties
    /// Whether the message is wider than the view, so that sideways scrolling is its own.
    var scrollsSideways = false

    /// The scripts of the app run in a world of their own, which the message cannot reach.
    private static let world = WKContentWorld.world(name: "alldots.mail")

    // MARK: - Making
    static func make(observer: MailWebViewCoordinator) -> MailWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let controller = configuration.userContentController
        controller.addUserScript(WKUserScript(
            source: MailBodyScript.source, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: world
        ))
        controller.add(WeakMessageHandler(observer), contentWorld: world, name: MailBodyScript.handler)
        let view = MailWebView(frame: .zero, configuration: configuration)
        // The preview of a link would load its page here, before the person decided to open it.
        view.allowsLinkPreview = false
        return view
    }

    // MARK: - NSView
    override func scrollWheel(with event: NSEvent) {
        if scrollsSideways && abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY) {
            super.scrollWheel(with: event)
        } else {
            nextResponder?.scrollWheel(with: event)
        }
    }

    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        super.willOpenMenu(menu, with: event)
        // The page is no browser: it has nothing to go back to, and a window of its own would show nothing.
        let foreign = [
            "WKMenuItemIdentifierReload", "WKMenuItemIdentifierGoBack", "WKMenuItemIdentifierGoForward",
            "WKMenuItemIdentifierOpenLinkInNewWindow", "WKMenuItemIdentifierOpenImageInNewWindow",
            "WKMenuItemIdentifierDownloadLinkedFile", "WKMenuItemIdentifierDownloadImage"
        ]
        menu.items.filter { foreign.contains($0.identifier?.rawValue ?? "") }.forEach(menu.removeItem)
    }
}

/// The user content controller keeps its handlers alive, and with them would the view that owns it.
private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {

    private weak var target: MailWebViewCoordinator?

    init(_ target: MailWebViewCoordinator) {
        self.target = target
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}
