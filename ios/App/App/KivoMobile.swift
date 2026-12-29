import Capacitor
import Foundation
import UIKit
import WebKit

class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(KivoMobilePlugin())
        webView?.allowsBackForwardNavigationGestures = true
    }
}

@objc(KivoMobilePlugin)
public class KivoMobilePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "KivoMobilePlugin"
    public let jsName = "KivoMobile"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setServer", returnType: CAPPluginReturnPromise)
    ]

    private let serverKey = "kivo.mobile.server"

    @objc func setServer(_ call: CAPPluginCall) {
        guard let origin = call.getString("origin") else {
            call.reject("서버 주소가 필요합니다.")
            return
        }
        guard let current = webView?.url, isTrustedCaller(current) else {
            call.reject("앱 연결 화면에서만 서버를 변경할 수 있습니다.")
            return
        }
        guard let normalized = normalizeServerOrigin(origin) else {
            call.reject("올바른 KIVO 서버 주소가 아닙니다.")
            return
        }
        UserDefaults.standard.set(normalized, forKey: serverKey)
        call.resolve()
    }

    public override func shouldOverrideLoad(_ navigationAction: WKNavigationAction) -> NSNumber? {
        guard let url = navigationAction.request.url else { return nil }
        let scheme = url.scheme?.lowercased() ?? ""

        if scheme == "kivo" {
            handleKivo(url)
            return NSNumber(value: true)
        }

        let isMainFrame = navigationAction.targetFrame == nil || navigationAction.targetFrame?.isMainFrame == true
        guard isMainFrame, scheme == "http" || scheme == "https" else { return nil }
        guard let saved = savedServerURL(), sameOrigin(url, saved), hasNoCredentials(url) else { return nil }
        return NSNumber(value: false)
    }

    private func handleKivo(_ url: URL) {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme?.lowercased() == "kivo",
              let current = webView?.url,
              isTrustedCaller(current)
        else { return }

        switch components.host?.lowercased() {
        case "open":
            if let target = components.queryItems?.first(where: { $0.name == "url" })?.value {
                openExternal(target)
            }
        case "connect":
            loadBootstrapForChange()
        default:
            break
        }
    }

    private func openExternal(_ raw: String) {
        guard let url = URL(string: raw), let scheme = url.scheme?.lowercased() else { return }
        if scheme == "http" || scheme == "https" {
            guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  components.host != nil,
                  components.user == nil,
                  components.password == nil
            else { return }
        } else if scheme == "mailto" {
            guard url.absoluteString.count > "mailto:".count else { return }
        } else {
            return
        }

        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
    }

    private func loadBootstrapForChange() {
        guard let bridge = bridge else { return }
        var components = URLComponents(url: bridge.config.appStartServerURL, resolvingAgainstBaseURL: false)
        if components?.path.isEmpty == true { components?.path = "/" }
        components?.queryItems = [URLQueryItem(name: "change", value: "1")]
        guard let target = components?.url else { return }

        DispatchQueue.main.async {
            bridge.webView?.load(URLRequest(url: target))
        }
    }

    private func savedServerURL() -> URL? {
        guard let value = UserDefaults.standard.string(forKey: serverKey) else { return nil }
        return URL(string: value)
    }

    private func isTrustedCaller(_ current: URL) -> Bool {
        if let bridge = bridge, sameOrigin(current, bridge.config.appStartServerURL) { return true }
        if let saved = savedServerURL(), sameOrigin(current, saved) { return true }
        return false
    }

    private func normalizeServerOrigin(_ raw: String) -> String? {
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, !value.contains("?"), !value.contains("#") else { return nil }
        guard let parsed = URLComponents(string: value),
              let scheme = parsed.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              parsed.user == nil,
              parsed.password == nil,
              let host = parsed.host?.lowercased(),
              !host.isEmpty,
              !isLoopback(host)
        else { return nil }

        let path = parsed.path
        guard path.isEmpty || path == "/" else { return nil }

        let defaultPort = (scheme == "http" && parsed.port == 80) || (scheme == "https" && parsed.port == 443)
        var normalized = URLComponents()
        normalized.scheme = scheme
        normalized.host = host
        normalized.port = defaultPort ? nil : parsed.port
        return normalized.string
    }

    private func isLoopback(_ hostname: String) -> Bool {
        let host = hostname.lowercased()
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
            .trimmingCharacters(in: CharacterSet(charactersIn: "."))
        return host == "localhost" ||
            host.hasSuffix(".localhost") ||
            host == "0.0.0.0" ||
            host.hasPrefix("127.") ||
            host == "::" ||
            host == "::1" ||
            host == "0:0:0:0:0:0:0:0" ||
            host == "0:0:0:0:0:0:0:1" ||
            host == "::ffff:127.0.0.1" ||
            host == "::ffff:7f00:1"
    }

    private func hasNoCredentials(_ url: URL) -> Bool {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
        return components.user == nil && components.password == nil
    }

    private func sameOrigin(_ first: URL, _ second: URL) -> Bool {
        guard let a = URLComponents(url: first, resolvingAgainstBaseURL: false),
              let b = URLComponents(url: second, resolvingAgainstBaseURL: false),
              let aScheme = a.scheme?.lowercased(),
              let bScheme = b.scheme?.lowercased(),
              let aHost = a.host?.lowercased(),
              let bHost = b.host?.lowercased()
        else { return false }
        return aScheme == bScheme && aHost == bHost && effectivePort(a) == effectivePort(b)
    }

    private func effectivePort(_ components: URLComponents) -> Int? {
        if let port = components.port { return port }
        switch components.scheme?.lowercased() {
        case "http": return 80
        case "https": return 443
        default: return nil
        }
    }
}
