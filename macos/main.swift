// Janela nativa do kubepainel: inicia o servidor embutido e mostra a interface no WebKit do sistema.
import AppKit
import WebKit

final class App: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    var window: NSWindow!
    var web: WKWebView!
    var server: Process?
    var serverInput: Pipe? // fechado pelo sistema se o app cair, o que encerra o servidor
    var origin: URL?
    var key = "" // o servidor só atende quem a apresenta
    var quitting = false
    var crashes: [Date] = []
    var titleObserver: NSKeyValueObservation?
    var destinations: [ObjectIdentifier: URL] = [:]

    func applicationDidFinishLaunching(_ note: Notification) {
        buildMenu()
        let config = WKWebViewConfiguration()
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.title = "Kubepainel"
        window.minSize = NSSize(width: 720, height: 480)
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("principal")
        titleObserver = web.observe(\.title) { [weak self] web, _ in
            self?.window.title = web.title.flatMap { $0.isEmpty ? nil : $0 } ?? "Kubepainel"
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        startServer()
    }

    // MARK: servidor

    func startServer() {
        // Apps abertos pelo Finder não recebem o PATH do terminal.
        let home = NSHomeDirectory()
        var env = ProcessInfo.processInfo.environment
        let dirs = ["/opt/homebrew/bin", "/usr/local/bin", "\(home)/.local/bin", "\(home)/bin", "\(home)/.krew/bin",
                    "\(home)/google-cloud-sdk/bin", "/opt/homebrew/share/google-cloud-sdk/bin", "\(home)/.rd/bin"]
        let path = dirs + (env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(separator: ":").map(String.init)
        guard path.contains(where: { FileManager.default.isExecutableFile(atPath: "\($0)/kubectl") }) else {
            return fail("Não encontrei o kubectl", "Instale com \"brew install kubectl\" e tente de novo.")
        }
        env["PATH"] = path.joined(separator: ":")
        env["KUBEPAINEL_APP"] = "1"
        env["PORT"] = nil

        let p = Process(), out = Pipe(), input = Pipe()
        p.executableURL = Bundle.main.bundleURL.appending(path: "Contents/Helpers/node")
        p.arguments = [Bundle.main.resourceURL!.appending(path: "server/server.mjs").path]
        p.currentDirectoryURL = URL(filePath: home)
        p.environment = env
        p.standardInput = input
        p.standardOutput = out
        p.standardError = logFile() ?? FileHandle.nullDevice
        out.fileHandleForReading.readabilityHandler = { [weak self] h in
            let data = h.availableData
            if data.isEmpty { h.readabilityHandler = nil; return }
            guard let text = String(data: data, encoding: .utf8),
                  let r = text.range(of: #"http://127\.0\.0\.1:\d+/#key=\w+"#, options: .regularExpression),
                  let url = URL(string: String(text[r])) else { return }
            let key = url.fragment()?.replacing("key=", with: "") ?? ""
            DispatchQueue.main.async { self?.origin = URL(string: "http://127.0.0.1:\(url.port ?? 0)"); self?.key = key; self?.web.load(URLRequest(url: url)) }
        }
        p.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, !self.quitting else { return }
                self.fail("O servidor do Kubepainel parou", "Veja os detalhes em ~/Library/Logs/Kubepainel.log.")
            }
        }
        do { try p.run() } catch { return fail("Não consegui iniciar o Kubepainel", error.localizedDescription) }
        server = p
        serverInput = input
    }

    func logFile() -> FileHandle? {
        let url = URL(filePath: NSHomeDirectory()).appending(path: "Library/Logs/Kubepainel.log")
        FileManager.default.createFile(atPath: url.path, contents: nil)
        return try? FileHandle(forWritingTo: url)
    }

    func fail(_ title: String, _ detail: String) {
        let a = NSAlert()
        a.messageText = title
        a.informativeText = detail
        a.addButton(withTitle: "Tentar de novo")
        a.addButton(withTitle: "Encerrar")
        if a.runModal() == .alertFirstButtonReturn { startServer() } else { NSApp.terminate(nil) }
    }

    // As alterações em memória vivem no servidor e se perdem ao encerrar.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let known = pendingCount(), n = known ?? 0
        #if SELFTEST
        try? "\(n)".write(toFile: "\(ProcessInfo.processInfo.environment["SELFTEST_OUT"]!)/pendentes.txt", atomically: true, encoding: .utf8)
        return .terminateNow
        #else
        guard known == nil || n > 0 else { return .terminateNow }
        let a = NSAlert()
        a.messageText = known == nil ? "Não consegui conferir se há alterações não aplicadas" : n == 1 ? "Há 1 alteração não aplicada" : "Há \(n) alterações não aplicadas"
        a.informativeText = "Se encerrar agora, o que está em memória será perdido. O cluster não muda."
        a.addButton(withTitle: "Voltar")
        a.addButton(withTitle: "Encerrar mesmo assim")
        if a.runModal() != .alertFirstButtonReturn { return .terminateNow }
        window.makeKeyAndOrderFront(nil)
        return .terminateCancel
        #endif
    }

    /// nil quando o servidor não respondeu: na dúvida, pergunta antes de encerrar.
    func pendingCount() -> Int? {
        guard let origin, server?.isRunning == true else { return 0 }
        let done = DispatchSemaphore(value: 0)
        nonisolated(unsafe) var n: Int?
        var request = URLRequest(url: origin.appending(path: "api/pending"), timeoutInterval: 2)
        request.setValue(key, forHTTPHeaderField: "X-Kubepainel")
        URLSession.shared.dataTask(with: request) { data, _, _ in
            if let data, let list = try? JSONSerialization.jsonObject(with: data) as? [Any] { n = list.count }
            done.signal()
        }.resume()
        _ = done.wait(timeout: .now() + 2.5)
        return n
    }

    func applicationWillTerminate(_ note: Notification) {
        quitting = true
        guard let server, server.isRunning else { return }
        server.terminate() // o servidor encerra proxies e port-forwards
        let limit = Date().addingTimeInterval(3)
        while server.isRunning && Date() < limit { usleep(20_000) }
    }

    // Fechar a janela mantém os port-forwards; clicar no Dock reabre; Cmd+Q encerra tudo.
    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { false }
    func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        return true
    }

    // MARK: navegação

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if action.shouldPerformDownload { return decisionHandler(.download) }
        if url.host() == origin?.host(), url.port == origin?.port { return decisionHandler(.allow) }
        decisionHandler(.cancel)
        openOutside(url)
    }

    // Links de port-forward abrem no navegador padrão.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { openOutside(url) }
        return nil
    }

    func openOutside(_ url: URL) {
        if url.scheme == "http" || url.scheme == "https" { NSWorkspace.shared.open(url) }
    }

    // Recarrega sozinho, mas não para sempre: 3 quedas em um minuto viram aviso.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        crashes = crashes.filter { $0.timeIntervalSinceNow > -60 } + [Date()]
        guard crashes.count >= 3 else { webView.reload(); return }
        crashes = []
        let a = NSAlert()
        a.messageText = "A página do Kubepainel parou várias vezes"
        a.addButton(withTitle: "Tentar de novo")
        a.addButton(withTitle: "Encerrar")
        if a.runModal() == .alertFirstButtonReturn { webView.reload() } else { NSApp.terminate(nil) }
    }

    // MARK: download dos logs

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping @MainActor (URL?) -> Void) {
        #if SELFTEST
        let test = URL(filePath: ProcessInfo.processInfo.environment["SELFTEST_OUT"]!).appending(path: suggestedFilename)
        completionHandler(test)
        #else
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for: window) { r in
            guard r == .OK, let url = panel.url else { return completionHandler(nil) }
            // A substituição já foi confirmada no painel, e o WebKit não sobrescreve arquivos.
            try? FileManager.default.removeItem(at: url)
            completionHandler(url)
        }
        #endif
    }

    // MARK: menu (sem ele, copiar, colar e Cmd+Q não funcionam)

    func buildMenu() {
        let main = NSMenu()
        func menu(_ title: String, _ items: [NSMenuItem]) {
            let holder = NSMenuItem(), m = NSMenu(title: title)
            items.forEach(m.addItem)
            holder.submenu = m
            main.addItem(holder)
        }
        func item(_ title: String, _ action: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            i.target = target
            return i
        }
        menu("Kubepainel", [
            item("Sobre o Kubepainel", #selector(NSApplication.orderFrontStandardAboutPanel(_:))), .separator(),
            item("Ocultar Kubepainel", #selector(NSApplication.hide(_:)), "h"), .separator(),
            item("Encerrar Kubepainel", #selector(NSApplication.terminate(_:)), "q"),
        ])
        menu("Editar", [
            item("Desfazer", Selector(("undo:")), "z"), item("Refazer", Selector(("redo:")), "z", [.command, .shift]), .separator(),
            item("Recortar", #selector(NSText.cut(_:)), "x"), item("Copiar", #selector(NSText.copy(_:)), "c"),
            item("Colar", #selector(NSText.paste(_:)), "v"), item("Selecionar tudo", #selector(NSText.selectAll(_:)), "a"),
        ])
        menu("Visualizar", [
            item("Recarregar", #selector(reload), "r", target: self), .separator(),
            item("Aumentar", #selector(zoomIn), "+", target: self), item("Diminuir", #selector(zoomOut), "-", target: self),
            item("Tamanho original", #selector(zoomReset), "0", target: self), .separator(),
            item("Tela cheia", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        menu("Janela", [
            item("Fechar", #selector(NSWindow.performClose(_:)), "w"), item("Minimizar", #selector(NSWindow.performMiniaturize(_:)), "m"),
        ])
        NSApp.mainMenu = main
    }

    @objc func reload() { web.reload() }
    @objc func zoomIn() { web.pageZoom = min(web.pageZoom + 0.1, 2) }
    @objc func zoomOut() { web.pageZoom = max(web.pageZoom - 0.1, 0.5) }
    @objc func zoomReset() { web.pageZoom = 1 }

    #if SELFTEST
    // Só na versão de teste: roda um roteiro na página e grava resultado e imagem.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let env = ProcessInfo.processInfo.environment
        guard let js = env["SELFTEST_JS"], let dir = env["SELFTEST_OUT"], let code = try? String(contentsOfFile: js, encoding: .utf8) else { return }
        webView.callAsyncJavaScript(code, arguments: [:], in: nil, in: .page) { result in
            try? "\(result)".write(toFile: "\(dir)/resultado.txt", atomically: true, encoding: .utf8)
            webView.takeSnapshot(with: nil) { image, _ in
                if let t = image?.tiffRepresentation, let png = NSBitmapImageRep(data: t)?.representation(using: .png, properties: [:]) {
                    try? png.write(to: URL(filePath: "\(dir)/tela.png"))
                }
                NSApp.terminate(nil)
            }
        }
    }
    #endif
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
