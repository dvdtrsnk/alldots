import CoreKit

extension SessionUser {

    /// Who the person is: the server and the address they sign in with there. What else the session says of them, such
    /// as the role, may change while they stay the same person.
    var account: String { "\(serverUrl)|\(email.lowercased())" }
}
