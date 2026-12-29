/** Source-only private member reader. No public cache or shared bearer URL.
 * Every private article and bounded audio range is resolved by existing native
 * entitlement endpoints. Physical Mac/device acceptance remains open. */
export const iosProtectedReaderSwift = String.raw`
struct NativeArticleRoute:Hashable {let path:String}
func safeNativeReaderPath(_ value:String,origin:String)->String?{
    guard value.utf16.count<=512 else{return nil}
    let path=value.hasPrefix(origin+"/") ? String(value.dropFirst(origin.count)):value
    guard path.hasPrefix("/"),!path.hasPrefix("//"),
          path.range(of:#"[?#%\\\s]"#,options:.regularExpression)==nil else{return nil}
    let segments=path.dropFirst().split(separator:"/",omittingEmptySubsequences:false)
    let reserved:Set<String>=["admin","api","builder","login","setup","member-auth","members","media","auth","enroll"]
    guard let first=segments.first,!reserved.contains(first.lowercased()),segments.allSatisfy({
        !$0.isEmpty&&$0 != "."&&$0 != ".."&&$0.range(of:"^[A-Za-z0-9._~-]+$",options:.regularExpression) != nil
    })else{return nil}
    return path
}
struct NativeProtectedArticle:Decodable,Sendable{
    let siteId:String;let appId:String;let origin:String;let specRevision:Int;let kind:String;let visibility:String
    let offlineAllowed:Bool;let resourceId:String;let path:String;let title:String;let blocks:[Block]
    func valid(spec:FrozenSpec,expectedPath:String)->Bool{
        siteId==spec.siteId&&appId==spec.appId&&origin==spec.origin&&specRevision==spec.revision&&
        kind=="protected-article"&&visibility=="entitlement-restricted" && !offlineAllowed &&
        UUID(uuidString:resourceId) != nil&&path==expectedPath&&safeNativeReaderPath(path,origin:spec.origin)==path&&
        title.utf16.count<=200&&blocks.count<=100&&blocks.allSatisfy{$0.text.utf16.count<=4000}&&
        blocks.reduce(0,{$0+$1.text.utf16.count})<=20000
    }
}
struct ProtectedPodcastEpisode:Decodable,Identifiable,Sendable{
    let id:String;let title:String;let showTitle:String;let size:Int64;let mime:String;let revision:String
    var valid:Bool{
        UUID(uuidString:id) != nil && title.utf16.count<=200 && showTitle.utf16.count<=200 &&
        size>0&&size<=9007199254740991&&["audio/mpeg","audio/mp4","audio/ogg","audio/wav"].contains(mime)&&
        revision.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil
    }
}
struct ProtectedPodcastPage:Decodable,Sendable{
    let siteId:String;let appId:String;let origin:String;let specRevision:Int;let offlineAllowed:Bool
    let episodes:[ProtectedPodcastEpisode];let nextPage:Int?;let incomplete:Bool
}
actor ProtectedAudioRangeClient:NativeAudioRangeSource {
    nonisolated let maximumChunk:Int64=256*1024
    private let session:NativeAppleSession
    private let episode:ProtectedPodcastEpisode
    private var closed=false
    init(session:NativeAppleSession,episode:ProtectedPodcastEpisode){self.session=session;self.episode=episode}
    func read(offset:Int64,length:Int64)async throws->Data{
        guard !closed,episode.valid,offset>=0,offset<episode.size,length>0,length<=maximumChunk,length<=episode.size-offset
        else{throw URLError(.resourceUnavailable)}
        try Task.checkCancellation()
        // Canonical protected endpoint checks the current bearer, actor,
        // entitlement, rights and revision on EVERY exact bounded read.
        let data=try await session.protectedAudio(episode:episode,offset:offset,length:length)
        try Task.checkCancellation()
        guard !closed,data.count==Int(length)else{throw URLError(.resourceUnavailable)}
        return data
    }
    func close()async{closed=true}
}

struct MemberArticlePathView:View {
    @ObservedObject var account:NativeAccountController
    @State private var value=""
    @State private var route:NativeArticleRoute?
    @State private var error=""
    var body:some View{
        Form{
            TextField("Article URL or path",text:$value).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("Open article"){
                if let path=safeNativeReaderPath(value.trimmingCharacters(in:.whitespacesAndNewlines),origin:account.spec.origin){route=NativeArticleRoute(path:path);error=""}
                else{error="Enter an article path on this site."}
            }
            if !error.isEmpty{Text(error)}
        }.navigationTitle("Member article").navigationDestination(item:$route){route in LinkedNativeArticleView(account:account,path:route.path)}
    }
}
struct LinkedNativeArticleView:View {
    @ObservedObject var account:NativeAccountController
    let path:String
    @State private var publicItem:Detail?
    @State private var memberItem:NativeProtectedArticle?
    @State private var status="Loading article…"
    @State private var generation=UUID()
    @Environment(\.scenePhase) private var scenePhase
    var body:some View{
        ScrollView{VStack(alignment:.leading,spacing:12){
            if let article=publicItem{Text(article.title).font(.title);ForEach(Array(article.blocks.enumerated()),id:\.offset){entry in Text(entry.element.text)}}
            else if let article=memberItem,account.connected{
                VStack(alignment:.leading,spacing:12){
                    Text(article.title).font(.title);Text("Member article")
                    ForEach(Array(article.blocks.enumerated()),id:\.offset){entry in Text(entry.element.text)}
                }.privacySensitive()
            }else{Text(status);Button("Retry"){Task{await load()}}}
        }.padding()}.navigationTitle("Article").task{await load()}
            .onDisappear{generation=UUID();memberItem=nil}
            .onChange(of:account.connected){_,active in if !active{generation=UUID();memberItem=nil;status="Sign in again to read member content."}}
            .onChange(of:scenePhase){_,phase in if phase != .active{generation=UUID();memberItem=nil;status="Recheck current member access."}}
    }
    @MainActor private func load()async{
        let token=UUID();generation=token;publicItem=nil;memberItem=nil;status="Loading article…"
        do{
            let item=try await PublicReader(spec:account.spec).article(path:path)
            guard generation==token else{return};publicItem=item;return
        }catch{}
        guard generation==token else{return}
        guard account.connected,let native=account.native else{status="Article unavailable. Sign in to check member access.";return}
        do{
            let current=try await native.protectedArticle(path:path)
            guard generation==token,await native.hasSession() else{return}
            memberItem=current
        }catch{guard generation==token else{return};memberItem=nil;status="Member article unavailable. Recheck access."}
    }
}

struct ProtectedPodcastView:View{
    @ObservedObject var account:NativeAccountController
    @StateObject private var playback=NativePodcastPlayback()
    @State private var episodes:[ProtectedPodcastEpisode]=[]
    @State private var page=1
    @State private var nextPage:Int?
    @State private var status="Checking member podcasts…"
    @State private var generation=UUID()
    @Environment(\.scenePhase) private var scenePhase
    var body:some View{
        List{
            Section("Member playback"){
                Text(playback.status)
                Button("Pause"){playback.pause()}.disabled(!playback.available)
                Button("Resume"){playback.resume()}.disabled(!playback.available)
                Button("Stop"){playback.stop()}
                if playback.duration>0{Slider(value:Binding(get:{min(playback.position,playback.duration)},set:{playback.seek($0)}),in:0...playback.duration).accessibilityLabel("Episode position")}
            }
            Section("Member episodes"){
                Text(status);Button("Refresh"){Task{await load(1)}}
                ForEach(episodes){episode in
                    Button("Play "+episode.title){if let session=account.native{Task{await playback.startProtected(spec:account.spec,episode:episode,page:page,session:session)}}}
                }
                if let next=nextPage{Button("Next page"){Task{await load(next)}}}
            }
        }.privacySensitive().navigationTitle("Member podcasts").task{await load(1)}
            .onDisappear{generation=UUID();episodes=[];playback.stop()}
            .onChange(of:account.connected){_,active in if !active{generation=UUID();episodes=[];playback.stop();status="Sign in again."}}
            .onChange(of:scenePhase){_,phase in if phase != .active{generation=UUID();episodes=[];playback.stop();status="Recheck member access."}}
    }
    @MainActor private func load(_ proposedPage:Int)async{
        playback.stop()
        guard account.connected,let native=account.native else{episodes=[];status="Sign in again.";return}
        let token=UUID();generation=token;episodes=[];nextPage=nil;status="Checking member podcasts…"
        do{
            let result=try await native.protectedPodcasts(page:proposedPage)
            guard generation==token else{return}
            episodes=result.episodes;nextPage=result.nextPage;page=proposedPage
            status=episodes.isEmpty ? "No playable member episodes on this page." : "Member episodes"
        }catch{guard generation==token else{return};episodes=[];status="Member podcasts unavailable."}
    }
}
`
