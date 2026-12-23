/// Whether this app has the screens of the shared spaces. The Mac app has none, so the shared layer lists and merges in
/// nothing of a space there: an item of a space the app cannot open in its tenant must not be offered at all.
enum SpacesOffer {

    static var isOffered: Bool {
        #if os(macOS)
        false
        #else
        true
        #endif
    }
}
