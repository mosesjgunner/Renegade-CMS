/** Source-only native Apple public podcast playback. AVFoundation never
 * receives an HTTP URL: a custom resource loader validates every bounded
 * same-origin range and a pinned public media ETag. Requires Xcode/device QA. */
export const iosPublicAudioSwift = String.raw`
struct PublicPodcast: Decodable, Identifiable {
    let siteId: String; let appId: String; let origin: String; let revision: Int
    let kind: String; let visibility: String; let resourceId: String; let title: String
    let audioPath: String; let mimeType: String; let sizeBytes: Int64
    var id: String { resourceId }
    func valid(for spec: FrozenSpec) -> Bool {
        guard spec.audience == "reader", spec.features.contains("podcasts"),
              siteId == spec.siteId, appId == spec.appId, origin == spec.origin,
              revision == spec.revision, kind == "public-podcast", visibility == "public",
              UUID(uuidString:resourceId) != nil, title.utf16.count <= 200, !title.isEmpty,
              audioPath.hasPrefix("/media/"), UUID(uuidString:String(audioPath.dropFirst(7))) != nil,
              audioPath.utf16.count == 43, sizeBytes > 0, sizeBytes <= 9007199254740991,
              ["audio/mpeg","audio/mp4","audio/ogg","audio/wav"].contains(mimeType)
        else { return false }
        return true
    }
}

protocol NativeAudioRangeSource: Sendable {
    var maximumChunk:Int64 {get}
    func read(offset:Int64,length:Int64) async throws -> Data
    func close() async
}
actor PublicAudioRangeClient:NativeAudioRangeSource {
    nonisolated let maximumChunk:Int64=1024*1024
    private let address: URL
    private let expectedMime: String
    private let total: Int64
    private let session: URLSession
    private var revision: String?
    private var closed = false

    init(spec: FrozenSpec, episode: PublicPodcast) throws {
        guard episode.valid(for:spec),
              let base = URLComponents(string:spec.origin),
              let url = URL(string:spec.origin + episode.audioPath),
              let parts = URLComponents(url:url,resolvingAgainstBaseURL:false),
              parts.scheme == "https", parts.host == base.host, parts.port == nil,
              parts.user == nil, parts.password == nil, parts.path == episode.audioPath,
              parts.query == nil, parts.fragment == nil else { throw URLError(.badURL) }
        address=url; expectedMime=episode.mimeType; total=episode.sizeBytes
        let configuration=URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage=nil; configuration.httpShouldSetCookies=false
        configuration.urlCredentialStorage=nil; configuration.urlCache=nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest=15; configuration.timeoutIntervalForResource=30
        session=URLSession(configuration:configuration,delegate:NoRedirect(),delegateQueue:nil)
    }

    func read(offset: Int64, length: Int64) async throws -> Data {
        guard !closed, offset >= 0, offset < total, length > 0,
              length <= maximumChunk, length <= total-offset else { throw URLError(.badURL) }
        try Task.checkCancellation()
        let end=offset+length-1
        var request=URLRequest(url:address)
        request.setValue("bytes=\(offset)-\(end)",forHTTPHeaderField:"Range")
        request.setValue("identity",forHTTPHeaderField:"Accept-Encoding")
        request.setValue(expectedMime,forHTTPHeaderField:"Accept")
        request.httpShouldHandleCookies=false
        let (bytes,response)=try await session.bytes(for:request)
        guard let http=response as? HTTPURLResponse, http.url == address, http.statusCode == 206,
              http.mimeType == expectedMime,
              http.value(forHTTPHeaderField:"Content-Range") == "bytes \(offset)-\(end)/\(total)",
              http.value(forHTTPHeaderField:"Content-Length") == String(length),
              (http.value(forHTTPHeaderField:"Content-Encoding") ?? "identity").lowercased() == "identity",
              let etag=http.value(forHTTPHeaderField:"ETag"),
              etag.range(of:#"^"?sha256:[a-fA-F0-9]{64}"?$"#,options:.regularExpression) != nil
        else { throw URLError(.badServerResponse) }
        var data=Data(); data.reserveCapacity(Int(length))
        for try await byte in bytes {
            try Task.checkCancellation()
            guard !closed, data.count < Int(length) else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        guard !closed, data.count == Int(length) else { throw URLError(.badServerResponse) }
        try Task.checkCancellation()
        // Pin the first verified revision. If a public asset changes mid-play,
        // fail rather than combine bytes from different file versions.
        if let revision=revision { guard revision == etag else { throw URLError(.badServerResponse) } }
        else { revision=etag }
        return data
    }
    func close() async { closed=true; session.invalidateAndCancel() }
}

final class NativeAudioResourceLoader: NSObject, AVAssetResourceLoaderDelegate, @unchecked Sendable {
    let queue=DispatchQueue(label:"org.renegade.public-audio-loader")
    let assetURL: URL
    private let client:any NativeAudioRangeSource
    private let mime: String
    private let size: Int64
    private var pending: [ObjectIdentifier:Task<Void,Never>] = [:]
    private var stopped=false

    convenience init(spec:FrozenSpec,episode:PublicPodcast)throws{
        try self.init(client:PublicAudioRangeClient(spec:spec,episode:episode),mediaID:episode.resourceId,mime:episode.mimeType,size:episode.sizeBytes)
    }
    init(client:any NativeAudioRangeSource,mediaID:String,mime:String,size:Int64)throws{
        guard UUID(uuidString:mediaID) != nil,size>0,
              ["audio/mpeg","audio/mp4","audio/ogg","audio/wav"].contains(mime),
              let url=URL(string:"renegade-audio://local/"+mediaID) else{throw URLError(.badURL)}
        self.client=client;assetURL=url;self.mime=mime;self.size=size
    }

    func resourceLoader(_ loader:AVAssetResourceLoader,shouldWaitForLoadingOfRequestedResource request:AVAssetResourceLoadingRequest) -> Bool {
        guard !stopped, request.request.url == assetURL, pending.count < 4 else {
            request.finishLoading(with:URLError(.resourceUnavailable)); return true
        }
        if let info=request.contentInformationRequest {
            info.contentType=UTType(mimeType:mime)?.identifier ?? UTType.audio.identifier
            info.contentLength=size; info.isByteRangeAccessSupported=true
        }
        guard let dataRequest=request.dataRequest else { request.finishLoading(); return true }
        let start=max(dataRequest.requestedOffset,dataRequest.currentOffset)
        guard dataRequest.requestedOffset >= 0, start >= dataRequest.requestedOffset,
              start <= size, dataRequest.requestedLength >= 0 else {
            request.finishLoading(with:URLError(.badURL));return true
        }
        let requestedEnd: Int64
        if dataRequest.requestsAllDataToEndOfResource { requestedEnd=size }
        else {
            let (end,overflow)=dataRequest.requestedOffset.addingReportingOverflow(Int64(dataRequest.requestedLength))
            guard !overflow, end >= start else { request.finishLoading(with:URLError(.badURL));return true }
            requestedEnd=min(end,size)
        }
        if start == requestedEnd { request.finishLoading();return true }
        let identifier=ObjectIdentifier(request)
        guard pending[identifier] == nil else { return true }
        let client=self.client
        pending[identifier]=Task { [weak self] in
            do {
                var cursor=start
                while cursor < requestedEnd {
                    try Task.checkCancellation()
                    let length=min(client.maximumChunk,requestedEnd-cursor)
                    let bytes=try await client.read(offset:cursor,length:length)
                    guard let self=self, await self.deliver(bytes,request:request,id:identifier) else { return }
                    cursor+=Int64(bytes.count)
                }
                self?.finish(request,id:identifier,error:nil)
            } catch {
                self?.finish(request,id:identifier,error:error)
            }
        }
        return true
    }

    // All loading-request mutations and task-map transitions happen on the
    // delegate queue; canceled AV requests cannot receive late network bytes.
    private func deliver(_ bytes:Data,request:AVAssetResourceLoadingRequest,id:ObjectIdentifier) async -> Bool {
        await withCheckedContinuation { continuation in
            queue.async {
                guard !self.stopped, self.pending[id] != nil, let data=request.dataRequest else { continuation.resume(returning:false);return }
                data.respond(with:bytes);continuation.resume(returning:true)
            }
        }
    }
    private func finish(_ request:AVAssetResourceLoadingRequest,id:ObjectIdentifier,error:Error?) {
        queue.async {
            guard self.pending.removeValue(forKey:id) != nil, !self.stopped else { return }
            if let error=error { request.finishLoading(with:error) } else { request.finishLoading() }
        }
    }
    func resourceLoader(_ loader:AVAssetResourceLoader,didCancel request:AVAssetResourceLoadingRequest) {
        pending.removeValue(forKey:ObjectIdentifier(request))?.cancel()
    }
    func shutdown() {
        queue.async {
            self.stopped=true;self.pending.values.forEach { $0.cancel() };self.pending.removeAll()
            Task { await self.client.close() }
        }
    }
}

@MainActor final class NativePodcastPlayback: ObservableObject {
    @Published private(set) var status="Choose an episode."
    @Published private(set) var position:Double=0
    @Published private(set) var duration:Double=0
    @Published private(set) var available=false
    private var player:AVPlayer?
    private var loader:NativeAudioResourceLoader?
    private var itemObservation:NSKeyValueObservation?
    private var timeObserver:Any?
    private var endObserver:NSObjectProtocol?
    private var generation=UUID()

    func start(spec:FrozenSpec,episode:PublicPodcast) async {
        stop()
        let token=UUID();generation=token;status="Checking current episode…"
        do {
            // A listing is not permanent authorization. Re-resolve current
            // public metadata before starting any audio range request.
            let refreshed=try await PublicReader(spec:spec).podcasts()
            guard generation == token else { return }
            guard let current=refreshed.first(where:{$0.id==episode.id}) else { throw URLError(.resourceUnavailable) }
            // Activate native spoken-audio playback only after the user
            // selected a currently public episode.
            try AVAudioSession.sharedInstance().setCategory(.playback,mode:.spokenAudio)
            try AVAudioSession.sharedInstance().setActive(true)
            let loader=try NativeAudioResourceLoader(spec:spec,episode:current)
            configure(loader:loader,token:token)
        } catch {
            guard generation==token else{return}
            closePlayer();status="Audio unavailable. Retry the episode."
        }
    }
    func startProtected(spec:FrozenSpec,episode:ProtectedPodcastEpisode,page:Int,session:NativeAppleSession)async{
        stop()
        let token=UUID();generation=token;status="Checking current member access…"
        do{
            let refreshed=try await session.protectedPodcasts(page:page)
            guard generation==token else{return}
            guard let current=refreshed.episodes.first(where:{$0.id==episode.id&&$0.revision==episode.revision})
            else{throw URLError(.resourceUnavailable)}
            try AVAudioSession.sharedInstance().setCategory(.playback,mode:.spokenAudio)
            try AVAudioSession.sharedInstance().setActive(true)
            let loader=try NativeAudioResourceLoader(client:ProtectedAudioRangeClient(session:session,episode:current),mediaID:current.id,mime:current.mime,size:current.size)
            configure(loader:loader,token:token,protectedAudio:true)
        }catch{guard generation==token else{return};closePlayer();status="Member audio unavailable. Recheck access."}
    }
    private func configure(loader:NativeAudioResourceLoader,token:UUID,protectedAudio:Bool=false){
            self.loader=loader
            let asset=AVURLAsset(url:loader.assetURL)
            asset.resourceLoader.setDelegate(loader,queue:loader.queue)
            let item=AVPlayerItem(asset:asset)
            let player=AVPlayer(playerItem:item)
            if protectedAudio {item.preferredForwardBufferDuration=2;player.automaticallyWaitsToMinimizeStalling=false}
            self.player=player;status="Buffering…"
            itemObservation=item.observe(\.status,options:[.initial,.new]) { [weak self] item,_ in
                let state=item.status
                Task { @MainActor [weak self] in
                    guard let self=self,self.generation==token else { return }
                    if state == .readyToPlay {self.available=true;self.status="Ready to play."}
                    else if state == .failed {self.closePlayer();self.status="Audio unavailable. Retry the episode."}
                }
            }
            timeObserver=player.addPeriodicTimeObserver(forInterval:CMTime(seconds:0.5,preferredTimescale:600),queue:.main) { [weak self] time in
                Task { @MainActor [weak self] in
                    guard let self=self,self.generation==token,let player=self.player else { return }
                    let seconds=time.seconds, duration=player.currentItem?.duration.seconds ?? 0
                    if seconds.isFinite && seconds >= 0 {self.position=seconds}
                    if duration.isFinite && duration > 0 {self.duration=duration}
                    if player.timeControlStatus == .playing {self.status="Playing"}
                    else if player.timeControlStatus == .waitingToPlayAtSpecifiedRate {self.status="Buffering…"}
                }
            }
            endObserver=NotificationCenter.default.addObserver(forName:.AVPlayerItemDidPlayToEndTime,object:item,queue:.main) { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self=self,self.generation==token else { return }
                    self.status="Episode finished."
                }
            }
            player.play()
    }
    func pause() { player?.pause();if available {status="Paused"} }
    func resume() { if available {player?.play();status="Buffering…"} }
    func seek(_ seconds:Double) {
        guard let player=player,available,duration>0,seconds.isFinite else {return}
        let target=max(0,min(seconds,duration))
        player.seek(to:CMTime(seconds:target,preferredTimescale:600));position=target
    }
    private func closePlayer() {
        if let observer=timeObserver {player?.removeTimeObserver(observer)}
        timeObserver=nil;itemObservation?.invalidate();itemObservation=nil
        if let observer=endObserver {NotificationCenter.default.removeObserver(observer)}
        endObserver=nil;player?.pause();player?.replaceCurrentItem(with:nil);player=nil
        loader?.shutdown();loader=nil;available=false;position=0;duration=0
        try? AVAudioSession.sharedInstance().setActive(false,options:.notifyOthersOnDeactivation)
    }
    func stop() {generation=UUID();closePlayer();status="Choose an episode."}
}

struct PublicPodcastView: View {
    let spec:FrozenSpec
    @State private var episodes:[PublicPodcast]=[]
    @State private var status="Loading public podcasts…"
    @State private var generation=UUID()
    @StateObject private var playback=NativePodcastPlayback()
    var body:some View {
        List {
            Section("Playback") {
                Text(playback.status).accessibilityLabel(playback.status)
                Button("Pause"){playback.pause()}.disabled(!playback.available)
                Button("Resume"){playback.resume()}.disabled(!playback.available)
                Button("Stop"){playback.stop()}
                if playback.duration > 0 {
                    Slider(value:Binding(get:{min(playback.position,playback.duration)},set:{playback.seek($0)}),in:0...playback.duration)
                        .accessibilityLabel("Episode position")
                }
            }
            Section("Public podcasts") {
                Text(status)
                Button("Refresh"){Task{await load()}}
                ForEach(episodes) { episode in
                    Button("Play "+episode.title){Task{await playback.start(spec:spec,episode:episode)}}
                }
            }
        }.navigationTitle("Podcasts").task{await load()}.onDisappear{generation=UUID();playback.stop()}
    }
    @MainActor private func load() async {
        let token=UUID();generation=token;status="Loading public podcasts…"
        do {
            let result=try await PublicReader(spec:spec).podcasts()
            guard generation==token else{return}
            episodes=result;status=result.isEmpty ? "No public local audio yet." : "Public podcasts"
        }catch{guard generation==token else{return};episodes=[];status="Podcasts unavailable. Try again."}
    }
}
`
