import Foundation
import Capacitor
import Network

// Ported from Farmyard Rally's farm link plugin (hay-roller/plugins).
// Nearby multiplayer on iPhone with Apple's Network framework: the host
// advertises a Bonjour service and guests connect to it over one TCP link,
// with peer-to-peer Wi-Fi allowed (the AirDrop link), so phones need no router
// and needn't be on the same Wi-Fi. Just the radio work: who's in a party,
// slots, and the race itself are in js/net/party.js and lockstep.js.
//
// (This replaced MultipeerConnectivity, which tried a link over every network
// interface at once and often gave up before the peer-to-peer one came up,
// so joining failed more often than it worked.)
//
// A star, like the Android half: guests connect to the host only, and the
// host passes guests' inputs on to the others (js/net/party.js). Messages are the
// game's JSON. "Reliable" ones (lobby, race start, resyncs) go over the TCP
// link, each framed by a 4-byte length. "Unreliable" ones (race inputs,
// pings) go over UDP when it's up, so a late packet doesn't hold up the
// ones behind it the way TCP would; the race repeats recent inputs in every
// packet, so a lost one doesn't matter. Until UDP is up (or if it never
// comes up) they go over TCP like everything else.
//
// UDP: the host also advertises a _giggabike._udp service under the same
// name, and tells each guest (over TCP, in a frame starting with byte 0x01
// that the game never sees) a tag: the id it knows them by and a random
// secret. The guest starts every datagram with that tag and a newline so the
// host knows who sent it; anyone else on the network can't guess it, so
// can't pass themselves off as a player.
//
// Events: found {id, name}, lost {id}, connected {id, name},
// disconnected {id}, message {id, data}, error {message}.
@objc(GigaLinkPlugin)
public class GigaLinkPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GigaLinkPlugin"
    public let jsName = "GigaLink"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "invite", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise)
    ]

    // A host takes at most this many guests (four racers on the grid).
    private static let maxGuests = 3
    // Guest: tries at connecting before the game is told it failed.
    private static let maxJoinTries = 3
    private static let joinTryTimeout: TimeInterval = 8

    private let queue = DispatchQueue(label: "giga-link")
    private var listener: NWListener?
    private var browser: NWBrowser?
    private var serviceType = "_giggabike._tcp"
    private var myName = "Player"
    // Every open link, by the id the game knows it by.
    private var links: [String: NWConnection] = [:]
    private var names: [String: String] = [:]
    // Guest: hosts seen nearby, by id (their service name).
    private var found: [String: NWEndpoint] = [:]
    private var joinTries: [String: Int] = [:]
    private var nextId = 0
    // UDP for inputs (see the top). Host: a listener, and each guest's UDP
    // link once their first datagram arrives. Guest: one link to the host.
    private var serviceName = ""
    private var udpListener: NWListener?
    private var udpLinks: [String: NWConnection] = [:]
    private var myUdpId: [String: String] = [:] // guest: host id -> the tag the host knows us by
    private var udpTags: [String: String] = [:] // host: tag -> guest id
    private static let maxDatagram = 1200

    // Peer-to-peer allowed (no router needed); Nagle off, so small input
    // messages go straight away.
    private static func parameters() -> NWParameters {
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        tcp.connectionTimeout = Int(joinTryTimeout)
        let p = NWParameters(tls: nil, tcp: tcp)
        p.includePeerToPeer = true
        return p
    }

    private static func udpParameters() -> NWParameters {
        let p = NWParameters(dtls: nil, udp: NWProtocolUDP.Options())
        p.includePeerToPeer = true
        return p
    }

    private var udpType: String {
        serviceType.replacingOccurrences(of: "._tcp", with: "._udp")
    }

    private func emit(_ event: String, _ data: [String: Any]) {
        DispatchQueue.main.async { [weak self] in
            self?.notifyListeners(event, data: data)
        }
    }

    private func newId() -> String {
        nextId += 1
        return "p\(nextId)"
    }

    // A host advertises as "name<US>tag": the tag keeps the service name
    // unique, and is dropped when shown.
    private static let tagMark: Character = "\u{1F}"
    private static func displayName(_ service: String) -> String {
        guard let i = service.firstIndex(of: tagMark) else { return service }
        return String(service[..<i])
    }

    @objc func start(_ call: CAPPluginCall) {
        let role = call.getString("role") ?? "guest"
        serviceType = "_\(call.getString("service") ?? "giggabike")._tcp"
        var name = call.getString("name") ?? "Player"
        if name.isEmpty { name = "Player" }
        queue.async { [self] in
            stopAll()
            myName = name
            if role == "host" {
                startHosting(call)
            } else {
                startBrowsing(call)
            }
        }
    }

    // ---------- Host ----------

    private func startHosting(_ call: CAPPluginCall) {
        do {
            let l = try NWListener(using: GigaLinkPlugin.parameters())
            let tag = String(UUID().uuidString.prefix(4))
            serviceName = "\(String(myName.prefix(40)))\(GigaLinkPlugin.tagMark)\(tag)"
            l.service = NWListener.Service(name: serviceName, type: serviceType)
            var answered = false
            l.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                switch state {
                case .ready:
                    if !answered { answered = true; call.resolve() }
                case .failed(let error):
                    self.emit("error", ["message": "\(error)"])
                    if !answered { answered = true; call.reject("\(error)") }
                case .waiting(let error):
                    // Usually Local Network not allowed: the lobby says where to.
                    self.emit("error", ["message": "\(error)"])
                default:
                    break
                }
            }
            l.newConnectionHandler = { [weak self] conn in
                self?.accept(conn)
            }
            listener = l
            l.start(queue: queue)
            startUdpListener()
        } catch {
            emit("error", ["message": "\(error)"])
            call.reject("\(error)")
        }
    }

    // Host: inputs from guests over UDP. If this can't start, everything
    // just goes over TCP.
    private func startUdpListener() {
        guard let u = try? NWListener(using: GigaLinkPlugin.udpParameters()) else { return }
        u.service = NWListener.Service(name: serviceName, type: udpType)
        u.newConnectionHandler = { [weak self] conn in
            guard let self else { return }
            conn.start(queue: self.queue)
            self.receiveDatagrams(conn, from: nil)
        }
        u.stateUpdateHandler = { state in
            if case .failed = state { u.cancel() }
        }
        udpListener = u
        u.start(queue: queue)
    }

    private func accept(_ conn: NWConnection) {
        guard links.count < GigaLinkPlugin.maxGuests else {
            conn.cancel()
            return
        }
        let id = newId()
        links[id] = conn
        conn.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                // The guest says who they are in its first message (js/net/party.js).
                self.emit("connected", ["id": id, "name": ""])
                // Tell the guest its tag, for its UDP datagrams.
                let tag = "\(id):\(UUID().uuidString)"
                self.udpTags = self.udpTags.filter { $0.value != id }
                self.udpTags[tag] = id
                self.sendFrame(Data([0x01]) + Data("id:\(tag)".utf8), on: conn)
                self.receive(id, conn)
            case .failed, .cancelled:
                self.dropLink(id)
            default:
                break
            }
        }
        conn.start(queue: queue)
    }

    // ---------- Guest ----------

    private func startBrowsing(_ call: CAPPluginCall) {
        let b = NWBrowser(for: .bonjour(type: serviceType, domain: nil), using: GigaLinkPlugin.parameters())
        var answered = false
        b.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                if !answered { answered = true; call.resolve() }
            case .failed(let error):
                self.emit("error", ["message": "\(error)"])
                if !answered { answered = true; call.reject("\(error)") }
            case .waiting(let error):
                self.emit("error", ["message": "\(error)"])
            default:
                break
            }
        }
        b.browseResultsChangedHandler = { [weak self] _, changes in
            guard let self else { return }
            for change in changes {
                switch change {
                case .added(let r):
                    if case let .service(name, _, _, _) = r.endpoint {
                        self.found[name] = r.endpoint
                        self.emit("found", ["id": name, "name": GigaLinkPlugin.displayName(name)])
                    }
                case .removed(let r):
                    if case let .service(name, _, _, _) = r.endpoint {
                        self.found.removeValue(forKey: name)
                        self.emit("lost", ["id": name])
                    }
                default:
                    break
                }
            }
        }
        browser = b
        b.start(queue: queue)
    }

    // Guest: connect to a host found nearby (the id is its service name).
    @objc func invite(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else {
            call.reject("Unknown peer")
            return
        }
        queue.async { [self] in
            guard found[id] != nil else {
                call.reject("Unknown peer")
                return
            }
            joinTries[id] = 0
            tryJoin(id)
            call.resolve()
        }
    }

    // One try at connecting; a try that doesn't connect in time is retried a
    // couple of times before the game hears it failed.
    private func tryJoin(_ id: String) {
        guard let endpoint = found[id] else {
            emit("disconnected", ["id": id])
            return
        }
        if let old = links[id] {
            old.stateUpdateHandler = nil
            old.cancel()
        }
        let tries = (joinTries[id] ?? 0) + 1
        joinTries[id] = tries
        let conn = NWConnection(to: endpoint, using: GigaLinkPlugin.parameters())
        links[id] = conn
        names[id] = GigaLinkPlugin.displayName(id)
        var settled = false
        let retry = { [weak self] in
            guard let self, !settled else { return }
            settled = true
            conn.stateUpdateHandler = nil
            conn.cancel()
            if tries < GigaLinkPlugin.maxJoinTries {
                self.queue.asyncAfter(deadline: .now() + 0.5) { self.tryJoin(id) }
            } else {
                self.links.removeValue(forKey: id)
                self.joinTries.removeValue(forKey: id)
                self.emit("disconnected", ["id": id])
            }
        }
        conn.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                guard !settled else { return }
                settled = true
                self.joinTries.removeValue(forKey: id)
                conn.stateUpdateHandler = { [weak self] s in
                    switch s {
                    case .failed, .cancelled:
                        self?.dropLink(id)
                    default:
                        break
                    }
                }
                self.emit("connected", ["id": id, "name": self.names[id] ?? ""])
                self.receive(id, conn)
            case .failed:
                retry()
            default:
                break
            }
        }
        conn.start(queue: queue)
        queue.asyncAfter(deadline: .now() + GigaLinkPlugin.joinTryTimeout) {
            if !settled { retry() }
        }
    }

    // ---------- Both ----------

    // Messages are a 4-byte big-endian length, then that many bytes of text.
    private func receive(_ id: String, _ conn: NWConnection) {
        conn.receive(minimumIncompleteLength: 4, maximumLength: 4) { [weak self] head, _, done, error in
            guard let self else { return }
            guard error == nil, let head, head.count == 4 else {
                if done || error != nil { self.dropLink(id) }
                return
            }
            let len = head.reduce(0) { ($0 << 8) | Int($1) }
            guard len > 0, len < 4_000_000 else {
                self.dropLink(id)
                return
            }
            conn.receive(minimumIncompleteLength: len, maximumLength: len) { body, _, done2, error2 in
                guard error2 == nil, let body, body.count == len else {
                    self.dropLink(id)
                    return
                }
                if body.first == 0x01 {
                    self.control(id, body.dropFirst())
                } else if let text = String(data: body, encoding: .utf8) {
                    self.emit("message", ["id": id, "data": text])
                }
                if done2 {
                    self.dropLink(id)
                } else {
                    self.receive(id, conn)
                }
            }
        }
    }

    // A frame for the plugin itself, not the game.
    private func control(_ id: String, _ body: Data) {
        guard let text = String(data: body, encoding: .utf8) else { return }
        if text.hasPrefix("id:") {
            // Guest: the host told us our tag; open the UDP link to it.
            myUdpId[id] = String(text.dropFirst(3))
            openUdp(toHost: id)
        }
    }

    // Guest: a UDP link to the host's _udp service (same name as its _tcp
    // one). A few empty datagrams tell the host where we are.
    private func openUdp(toHost id: String) {
        guard let me = myUdpId[id] else { return }
        udpLinks[id]?.cancel()
        let endpoint = NWEndpoint.service(name: id, type: udpType, domain: "local.", interface: nil)
        let conn = NWConnection(to: endpoint, using: GigaLinkPlugin.udpParameters())
        udpLinks[id] = conn
        conn.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                for i in 0..<5 {
                    self.queue.asyncAfter(deadline: .now() + Double(i) * 0.3) {
                        if conn.state == .ready {
                            conn.send(content: Data("\(me)\n".utf8), completion: .contentProcessed { _ in })
                        }
                    }
                }
            case .failed, .cancelled:
                if self.udpLinks[id] === conn { self.udpLinks.removeValue(forKey: id) }
            default:
                break
            }
        }
        conn.start(queue: queue)
        receiveDatagrams(conn, from: id)
    }

    // Datagrams in. A guest's start "<tag>\n" (the host learns the guest's
    // UDP link from it); the host's are just the message. Empty ones are only
    // to say hello.
    private func receiveDatagrams(_ conn: NWConnection, from host: String?) {
        conn.receiveMessage { [weak self] data, _, _, error in
            guard let self else { return }
            if let data, !data.isEmpty {
                if let host {
                    if let text = String(data: data, encoding: .utf8) {
                        self.emit("message", ["id": host, "data": text])
                    }
                } else if let nl = data.firstIndex(of: 0x0A),
                          let tag = String(data: data[data.startIndex..<nl], encoding: .utf8),
                          let guest = self.udpTags[tag],
                          self.links[guest] != nil {
                    if self.udpLinks[guest] !== conn {
                        self.udpLinks[guest]?.cancel()
                        self.udpLinks[guest] = conn
                    }
                    let body = data[data.index(after: nl)...]
                    if !body.isEmpty, let text = String(data: body, encoding: .utf8) {
                        self.emit("message", ["id": guest, "data": text])
                    }
                }
            }
            if error == nil, conn.state != .cancelled {
                self.receiveDatagrams(conn, from: host)
            }
        }
    }

    private func sendFrame(_ body: Data, on conn: NWConnection) {
        var frame = Data()
        let n = UInt32(body.count)
        frame.append(contentsOf: [UInt8(n >> 24 & 0xff), UInt8(n >> 16 & 0xff), UInt8(n >> 8 & 0xff), UInt8(n & 0xff)])
        frame.append(body)
        conn.send(content: frame, completion: .contentProcessed { _ in })
    }

    private func dropLink(_ id: String) {
        udpLinks.removeValue(forKey: id)?.cancel()
        myUdpId.removeValue(forKey: id)
        udpTags = udpTags.filter { $0.value != id }
        guard let conn = links.removeValue(forKey: id) else { return }
        conn.stateUpdateHandler = nil
        conn.cancel()
        emit("disconnected", ["id": id])
    }

    // `to`: one peer's id, or leave it out for everyone linked.
    @objc func send(_ call: CAPPluginCall) {
        guard let text = call.getString("data") else {
            call.reject("No data")
            return
        }
        let to = call.getString("to")
        let reliable = call.getBool("reliable") ?? true
        queue.async { [self] in
            let body = Data(text.utf8)
            let ids = to.map { [$0] } ?? Array(links.keys)
            for id in ids {
                guard let conn = links[id], conn.state == .ready else { continue }
                // Unreliable and small: UDP if it's up for this peer.
                if !reliable, body.count <= GigaLinkPlugin.maxDatagram, let udp = udpLinks[id], udp.state == .ready {
                    var datagram = Data()
                    if let me = myUdpId[id] { datagram.append(Data("\(me)\n".utf8)) }
                    datagram.append(body)
                    udp.send(content: datagram, completion: .contentProcessed { _ in })
                } else {
                    sendFrame(body, on: conn)
                }
            }
            call.resolve()
        }
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        let id = call.getString("id")
        queue.async { [self] in
            if let id { dropLink(id) }
            call.resolve()
        }
    }

    private func stopAll() {
        listener?.cancel()
        listener = nil
        udpListener?.cancel()
        udpListener = nil
        for conn in udpLinks.values { conn.cancel() }
        udpLinks.removeAll()
        myUdpId.removeAll()
        udpTags.removeAll()
        browser?.cancel()
        browser = nil
        for conn in links.values {
            conn.stateUpdateHandler = nil
            conn.cancel()
        }
        links.removeAll()
        names.removeAll()
        found.removeAll()
        joinTries.removeAll()
    }

    @objc func stop(_ call: CAPPluginCall) {
        queue.async { [self] in
            stopAll()
            call.resolve()
        }
    }
}
