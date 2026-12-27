import Darwin

extension LaunchSpec {
    /// A direct /bin/sh -c invocation is still literal. Only the original form or injection selects shell syntax.
    func preparingLocalSession(resources: ShellResources?, loginName: String?,
                               hushLogin: Bool) throws -> (launch: LaunchSpec, ttyFile: String?) {
        try validate()
        var launch = self
        let session = launch.takeSession(resources)
        if let shell = try sessionShell() {
            let command = session.map { target in
                let program = Self.shellQuote(target.binary)
                let inner = Self.shellQuote("exec -l " + shell)
                return "\(program) attach \(target.name) /bin/bash --noprofile --norc -c \(inner)"
            } ?? shell
            (launch.executable, launch.arguments) = Self.shellInvocation(command, login: loginName != nil)
        } else if let session {
            launch.executable = session.binary
            launch.arguments = ["attach", session.name, executable] + arguments
        }
        launch.commandForm = .direct
        return (try launch.wrappingLocalLogin(loginName: loginName, hushLogin: hushLogin), session?.ttyFile)
    }

    private func sessionShell() throws -> String? {
        switch commandForm {
        case .direct:
            return nil
        case .shellText:
            guard executable == "/bin/sh", arguments.count == 2, arguments.first == "-c" else {
                throw VTError.host("Expected a shell command before login")
            }
            return try Self.shellText(arguments[1])
        case .injectedArguments:
            return ([executable] + arguments).map(Self.shellQuote).joined(separator: " ")
        }
    }

    private static func shellQuote(_ text: String) -> String {
        // A following combining mark can hide a quote from a Character search.
        let parts = text.utf8.split(separator: UInt8(ascii: "'"), omittingEmptySubsequences: false)
        return "'" + parts.map { String(decoding: $0, as: UTF8.self) }.joined(separator: "'\\''") + "'"
    }

    private mutating func takeSession(
        _ resources: ShellResources?
    ) -> (binary: String, name: String, ttyFile: String?)? {
        environment.removeValue(forKey: "ZMX_SESSION")
        let recorded = environment.removeValue(forKey: "YEN_PERSISTENT_SESSION_ZMX")
        guard let name = environment.removeValue(forKey: "YEN_PERSISTENT_SESSION"),
              (1...64).contains(name.utf8.count),
              name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }) else {
            return nil
        }

        let binary = recorded.flatMap(Self.sessionExecutable) ?? resources.flatMap { resource -> String? in
            let root = resource.directory.utf8
            guard let slash = root.lastIndex(of: UInt8(ascii: "/")) else { return nil }
            return Self.sessionExecutable(String(decoding: root[...slash], as: UTF8.self) + "bin/zmx")
        }
        guard let binary else { return nil }
        let tty = environment["ZMX_DIR"].flatMap { path in
            path.utf8.first == UInt8(ascii: "/") ? path + "/" + name + ".tty" : nil
        }
        return (binary, name, tty)
    }

    private static func sessionExecutable(_ path: String) -> String? {
        var info = stat()
        guard path.utf8.first == UInt8(ascii: "/"), stat(path, &info) == 0,
              info.st_mode & S_IFMT == S_IFREG, access(path, X_OK) == 0 else { return nil }
        return path
    }
}
