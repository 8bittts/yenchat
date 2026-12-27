extension LaunchSpec {
    enum CommandForm: Sendable {
        case direct, shellText, injectedArguments
    }

    public enum LocalCommand: Sendable {
        /// The host resolves the trusted command or default shell. A missing shell falls back to sh.
        case shell(String?)
        /// The host resolves the executable path. Arguments stay literal, even under login.
        case direct(executable: String, arguments: [String])
    }

    /// Supply the local account and its hushlogin decision, or nil if account lookup failed.
    public static func local(command: LocalCommand, loginName: String?, hushLogin: Bool,
                             environment: [String: String], workingDirectory: String?) throws -> Self {
        let program: String
        let arguments: [String]
        switch command {
        case .shell(let value):
            (program, arguments) = Self.shellInvocation(try Self.shellText(value), login: loginName != nil)
        case .direct(let executable, let argv):
            program = executable
            arguments = argv
        }
        var spec = Self(executable: program, arguments: arguments, environment: environment,
                        workingDirectory: workingDirectory)
        if case .shell = command, loginName == nil { spec.commandForm = .shellText }
        return try spec.wrappingLocalLogin(loginName: loginName, hushLogin: hushLogin)
    }

    static func shellText(_ value: String?) throws -> String {
        let shell = value ?? "sh"
        guard shell.contains(where: { !$0.isWhitespace }) else {
            throw VTError.host("A shell command must contain text")
        }
        return shell
    }

    /// Run `text` as a shell command line, whatever its first word is.
    mutating func setShellText(_ text: String) {
        (executable, arguments) = Self.shellInvocation(text, login: false)
        commandForm = .shellText
    }

    static func shellInvocation(_ text: String, login: Bool) -> (String, [String]) {
        // Bash exec -l supplies the login argv[0] without a parent shell.
        login ? ("/bin/bash", ["--noprofile", "--norc", "-c", "exec -l " + text]) : ("/bin/sh", ["-c", text])
    }

    /// Wrap the existing command so explicit environment settings survive login.
    func wrappingLocalLogin(loginName: String?, hushLogin: Bool) throws -> Self {
        try validate()
        var spec = self
        if let workingDirectory { spec.environment["PWD"] = workingDirectory }
        guard let loginName else { return spec }
        guard !loginName.isEmpty, loginName.utf8.first != UInt8(ascii: "-"), !loginName.utf8.contains(0) else {
            throw VTError.host("Invalid local login name")
        }
        // login -l preserves the requested directory.
        spec.executable = "/usr/bin/login"
        spec.arguments = (hushLogin ? ["-q"] : []) + ["-flp", loginName, executable] + arguments
        return spec
    }
}
