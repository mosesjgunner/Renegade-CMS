/** APP-04A source-only Apple system-browser sign-in. PKCE and tokens are
 * process-memory only; no WebView, local preferences, cache, or cross-origin
 * requests. Actual ASWebAuthenticationSession/device acceptance requires Mac. */
export const iosAccountSwift = String.raw`
struct NativeSessionInfo: Decodable, Sendable {
    let deviceId: String; let audience: String; let siteId: String; let appId: String
}
struct NativeProfileInfo: Decodable, Sendable {
    let scope: String; let profileId: String; let handle: String?; let displayName: String
    let bio: String; let visibility: String; let discoveryOptOut: Bool; let revision: String
}
struct NativeMembershipInfo: Decodable, Sendable {
    let siteId: String; let appId: String; let specRevision: Int
    let checkedAt: String; let state: String; let incomplete: Bool
}
private struct NativeTokenResponse: Decodable, Sendable {
    let accessToken: String; let refreshToken: String; let deviceId: String
    let accessExpiresAt: String; let refreshExpiresAt: String
}
private struct NativeAuthorizeResponse: Decodable, Sendable { let browserUrl: String }
private struct NativeRevokeResponse: Decodable, Sendable { let revoked: Bool }
private struct NativeAuthorizeRequest: Encodable {
    let platform = "ios"; let returnUri: String; let state: String; let challenge: String
    let method = "S256"
}
private struct NativeExchangeRequest: Encodable {
    let code: String; let verifier: String; let state: String; let returnUri: String
}
private struct NativeRefreshRequest: Encodable { let refreshToken: String }
private struct NativeEmptyRequest: Encodable {}
private struct NativeHTTPError: Error, Sendable { let status: Int }

private func nativeSecret(_ value:String) -> Bool {
    value.utf8.count == 43 && value.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil
}
private func nativeDate(_ value:String) -> Date? {
    let formatter=ISO8601DateFormatter()
    formatter.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
    if let date=formatter.date(from:value){return date}
    formatter.formatOptions=[.withInternetDateTime]
    return formatter.date(from:value)
}
private func nativeRandom() throws -> String {
    var bytes=[UInt8](repeating:0,count:32)
    let status=bytes.withUnsafeMutableBytes { buffer in
        SecRandomCopyBytes(kSecRandomDefault,buffer.count,buffer.baseAddress!)
    }
    guard status == errSecSuccess else { throw URLError(.resourceUnavailable) }
    return Data(bytes).base64EncodedString().replacingOccurrences(of:"+",with:"-")
        .replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")
}
private func nativeChallenge(_ value:String) -> String {
    Data(SHA256.hash(data:Data(value.utf8))).base64EncodedString()
        .replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")
}
private func equalNativeState(_ a:String,_ b:String)->Bool {
    guard nativeSecret(a),nativeSecret(b) else{return false}
    var difference:UInt8=0
    for (x,y) in zip(a.utf8,b.utf8){difference |= x ^ y}
    return difference==0
}

private final class NativeAppleTransport: @unchecked Sendable {
    let endpoint:String
    private let origin:String
    private let host:String
    private let session:URLSession
    init(spec:FrozenSpec)throws{
        guard ["reader","staff"].contains(spec.audience),UUID(uuidString:spec.appId) != nil,
              let base=URLComponents(string:spec.origin),base.scheme=="https",let hostname=base.host,
              base.port==nil,base.user==nil,base.password==nil,base.path.isEmpty,base.query==nil,base.fragment==nil
        else{throw URLError(.badURL)}
        origin=spec.origin;host=hostname;endpoint=origin+"/api/native/v1/"+spec.audience+"/"+spec.appId+"/"
        let config=URLSessionConfiguration.ephemeral
        config.httpCookieStorage=nil;config.httpShouldSetCookies=false;config.urlCredentialStorage=nil
        config.urlCache=nil;config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest=15;config.timeoutIntervalForResource=30
        session=URLSession(configuration:config,delegate:NoRedirect(),delegateQueue:nil)
    }
    func call(_ action:String,query:[URLQueryItem]=[],body:Data?=nil,bearer:String?=nil)async throws->Data{
        let publicPosts=["authorize","exchange","refresh"]
        let privatePosts=["logout","profile","community-terms","community-thread-create","community-reply","community-relationship","community-report","push-preferences","inbox-mark-read","store-handoff"]
        let privateReads=["session","profile","membership","community-terms","community-forums","community-threads","community-thread","community-rooms","community-room","community-relationships","community-safety","protected-article","protected-podcasts","inbox","inbox-notice","push-preferences","store-review","staff-dashboard","staff-drafts","staff-editorial","staff-proposals","staff-moderation","staff-jobs"]
        let method=body==nil ? "GET":"POST"
        guard (method=="GET" ? privateReads.contains(action) : publicPosts.contains(action)||privatePosts.contains(action)),
              (publicPosts.contains(action) ? bearer==nil : (bearer.map(nativeSecret) ?? false)),
              query.count<=8,query.allSatisfy({$0.name.utf8.count<=64&&($0.value?.utf8.count ?? 0)<=1024}),
              (body?.count ?? 0)<=4096,var components=URLComponents(string:endpoint+action)
        else{throw URLError(.badURL)}
        components.queryItems=query.isEmpty ? nil:query
        guard components.scheme=="https",components.host==host,components.port==nil,components.user==nil,
              components.password==nil,components.fragment==nil,let url=components.url
        else{throw URLError(.badURL)}
        var request=URLRequest(url:url)
        request.httpMethod=method;request.httpShouldHandleCookies=false
        request.setValue("application/json",forHTTPHeaderField:"Accept")
        request.setValue("no-store",forHTTPHeaderField:"Cache-Control")
        request.setValue("identity",forHTTPHeaderField:"Accept-Encoding")
        if let bearer=bearer{request.setValue("Bearer "+bearer,forHTTPHeaderField:"Authorization")}
        if let body=body{request.httpBody=body;request.setValue("application/json",forHTTPHeaderField:"Content-Type")}
        let (bytes,response)=try await session.bytes(for:request)
        guard let http=response as? HTTPURLResponse,http.url==url else{throw URLError(.badServerResponse)}
        guard http.statusCode==200||http.statusCode==201 else{throw NativeHTTPError(status:http.statusCode)}
        guard http.mimeType=="application/json" else{throw URLError(.badServerResponse)}
        var data=Data()
        for try await byte in bytes{
            try Task.checkCancellation();guard data.count<262144 else{throw URLError(.dataLengthExceedsMaximum)}
            data.append(byte)
        }
        return data
    }
    func protectedRange(id:String,revision:String,mime:String,total:Int64,offset:Int64,length:Int64,bearer:String)async throws->Data{
        guard UUID(uuidString:id) != nil,nativeSecret(bearer),
              revision.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil,
              ["audio/mpeg","audio/mp4","audio/ogg","audio/wav"].contains(mime),
              total>0,offset>=0,offset<total,length>0,length<=256*1024,length<=total-offset,
              var components=URLComponents(string:endpoint+"protected-podcast-audio")
        else{throw URLError(.badURL)}
        components.queryItems=[URLQueryItem(name:"id",value:id)]
        guard components.scheme=="https",components.host==host,components.port==nil,
              components.user==nil,components.password==nil,components.fragment==nil,let url=components.url
        else{throw URLError(.badURL)}
        let end=offset+length-1
        var request=URLRequest(url:url)
        request.httpShouldHandleCookies=false
        request.setValue("Bearer "+bearer,forHTTPHeaderField:"Authorization")
        request.setValue("bytes=\(offset)-\(end)",forHTTPHeaderField:"Range")
        request.setValue(revision,forHTTPHeaderField:"X-Renegade-Audio-Revision")
        request.setValue(mime,forHTTPHeaderField:"Accept")
        request.setValue("identity",forHTTPHeaderField:"Accept-Encoding")
        request.setValue("no-store",forHTTPHeaderField:"Cache-Control")
        let (bytes,response)=try await session.bytes(for:request)
        guard let http=response as? HTTPURLResponse,http.url==url else{throw URLError(.badServerResponse)}
        guard http.statusCode==206 else{throw NativeHTTPError(status:http.statusCode)}
        guard http.mimeType==mime,
              http.value(forHTTPHeaderField:"Content-Range")=="bytes \(offset)-\(end)/\(total)",
              http.value(forHTTPHeaderField:"Content-Length")==String(length),
              http.value(forHTTPHeaderField:"X-Renegade-Audio-Revision")==revision,
              (http.value(forHTTPHeaderField:"Content-Encoding") ?? "identity").lowercased()=="identity",
              (http.value(forHTTPHeaderField:"Cache-Control") ?? "").lowercased().contains("no-store")
        else{throw URLError(.badServerResponse)}
        var data=Data();data.reserveCapacity(Int(length))
        for try await byte in bytes{try Task.checkCancellation();guard data.count<Int(length)else{throw URLError(.dataLengthExceedsMaximum)};data.append(byte)}
        guard data.count==Int(length)else{throw URLError(.badServerResponse)}
        return data
    }
    func close(){session.invalidateAndCancel()}
}

actor NativeAppleSession {
    private struct Attempt:Sendable{let verifier:String;let state:String;let expires:Date}
    private struct Credentials:Sendable{let access:String;let refresh:String;let device:String;let accessUntil:Date;let refreshUntil:Date}
    private let spec:FrozenSpec
    private let callback:String
    private let transport:NativeAppleTransport
    private var attempt:Attempt?
    private var credentials:Credentials?
    private var generation=UUID()
    private var exchanging=false
    private var refreshTask:Task<Data,Error>?
    private var refreshID:UUID?

    init(spec:FrozenSpec)throws{
        guard let bundle=spec.iosId,bundle.range(of:"^[a-z][a-z0-9]*(\\.[a-z][a-z0-9]*){1,7}$",options:.regularExpression) != nil
        else{throw URLError(.badURL)}
        self.spec=spec;callback=bundle+":/oauth2redirect";transport=try NativeAppleTransport(spec:spec)
    }
    private func clear(){
        generation=UUID();attempt=nil;credentials=nil;exchanging=false
        refreshTask?.cancel();refreshTask=nil;refreshID=nil
    }
    func cancelLogin(){if credentials==nil{clear()}}
    func hasSession()->Bool{credentials != nil}
    func begin()async throws->URL{
        guard credentials==nil,attempt==nil,!exchanging else{throw URLError(.resourceUnavailable)}
        let verifier=try nativeRandom(),state=try nativeRandom(),epoch=UUID()
        generation=epoch;attempt=Attempt(verifier:verifier,state:state,expires:Date().addingTimeInterval(300))
        do{
            let body=try JSONEncoder().encode(NativeAuthorizeRequest(returnUri:callback,state:state,challenge:nativeChallenge(verifier)))
            let result=try JSONDecoder().decode(NativeAuthorizeResponse.self,from:await transport.call("authorize",body:body))
            guard generation==epoch,attempt?.state==state else{throw URLError(.cancelled)}
            let prefix=transport.endpoint+"consent?request="
            guard result.browserUrl.hasPrefix(prefix),
                  UUID(uuidString:String(result.browserUrl.dropFirst(prefix.count))) != nil,
                  let url=URL(string:result.browserUrl) else{throw URLError(.badURL)}
            return url
        }catch{if generation==epoch{clear()};throw error}
    }
    func complete(_ url:URL)async throws->NativeSessionInfo{
        guard let claim=attempt,claim.expires>Date(),!exchanging else{clear();throw URLError(.userAuthenticationRequired)}
        attempt=nil;exchanging=true
        let epoch=generation
        do{
            // Consume the single attempt before network exchange. Reject
            // duplicate, escaped, foreign, fragment or malformed callbacks.
            guard let parts=URLComponents(url:url,resolvingAgainstBaseURL:false),
                  parts.scheme==spec.iosId,parts.host==nil,parts.port==nil,parts.user==nil,parts.password==nil,
                  parts.percentEncodedPath=="/oauth2redirect",parts.fragment==nil,
                  let raw=parts.percentEncodedQuery,
                  raw.range(of:"^(code=[A-Za-z0-9_-]{43}&state=[A-Za-z0-9_-]{43}|state=[A-Za-z0-9_-]{43}&code=[A-Za-z0-9_-]{43})$",options:.regularExpression) != nil,
                  let items=parts.queryItems,items.count==2,
                  let code=items.first(where:{$0.name=="code"})?.value,
                  let state=items.first(where:{$0.name=="state"})?.value,
                  nativeSecret(code),equalNativeState(state,claim.state) else{throw URLError(.userAuthenticationRequired)}
            let body=try JSONEncoder().encode(NativeExchangeRequest(code:code,verifier:claim.verifier,state:state,returnUri:callback))
            let result=try JSONDecoder().decode(NativeTokenResponse.self,from:await transport.call("exchange",body:body))
            guard generation==epoch else{throw URLError(.cancelled)}
            let candidate=try checkedCredentials(result,expectedDevice:nil)
            let session=try JSONDecoder().decode(NativeSessionInfo.self,from:await transport.call("session",bearer:candidate.access))
            guard generation==epoch,validSession(session,device:candidate.device) else{throw URLError(.userAuthenticationRequired)}
            credentials=candidate;exchanging=false
            return session
        }catch{if generation==epoch{clear()};throw error}
    }
    private func checkedCredentials(_ reply:NativeTokenResponse,expectedDevice:String?)throws->Credentials{
        guard nativeSecret(reply.accessToken),nativeSecret(reply.refreshToken),UUID(uuidString:reply.deviceId) != nil,
              expectedDevice==nil || reply.deviceId==expectedDevice,
              let access=nativeDate(reply.accessExpiresAt),let refresh=nativeDate(reply.refreshExpiresAt),
              access>Date(),refresh>=access else{throw URLError(.userAuthenticationRequired)}
        return Credentials(access:reply.accessToken,refresh:reply.refreshToken,device:reply.deviceId,accessUntil:access,refreshUntil:refresh)
    }
    private func validSession(_ info:NativeSessionInfo,device:String)->Bool{
        info.deviceId==device&&info.siteId==spec.siteId&&info.appId==spec.appId&&info.audience==spec.audience
    }
    private func ensureAccess()async throws->Credentials{
        guard let current=credentials,current.refreshUntil>Date() else{clear();throw URLError(.userAuthenticationRequired)}
        if current.accessUntil>Date().addingTimeInterval(10){return current}
        let epoch=generation
        let task:Task<Data,Error>, id:UUID
        if let existing=refreshTask,let existingID=refreshID{task=existing;id=existingID}
        else{
            let body=try JSONEncoder().encode(NativeRefreshRequest(refreshToken:current.refresh))
            let transport=self.transport
            id=UUID();refreshID=id
            task=Task{try await transport.call("refresh",body:body)}
            refreshTask=task
        }
        do{
            let bytes=try await task.value
            guard generation==epoch else{throw URLError(.cancelled)}
            // A single rotating refresh is shared. After another waiter
            // commits it, never replay the old refresh token or overwrite newer credentials.
            if refreshID==id{
                let result=try JSONDecoder().decode(NativeTokenResponse.self,from:bytes)
                credentials=try checkedCredentials(result,expectedDevice:current.device)
                refreshTask=nil;refreshID=nil
            }
            guard let updated=credentials,updated.device==current.device else{throw URLError(.userAuthenticationRequired)}
            return updated
        }catch{
            if generation==epoch && refreshID==id{clear()}
            throw error
        }
    }
    func read<Reply:Decodable&Sendable>(_ action:String,query:[URLQueryItem]=[],as type:Reply.Type)async throws->Reply{
        let current=try await ensureAccess(),epoch=generation
        do{
            let bytes=try await transport.call(action,query:query,bearer:current.access)
            guard generation==epoch,credentials?.device==current.device else{throw URLError(.cancelled)}
            return try JSONDecoder().decode(type,from:bytes)
        }catch let failure as NativeHTTPError{
            if (failure.status==401||failure.status==404), generation==epoch, credentials?.access==current.access {
                // A resource denial need not be session revocation. Check the
                // current session separately; no stale private view is returned.
                do{
                    let info=try JSONDecoder().decode(NativeSessionInfo.self,from:await transport.call("session",bearer:current.access))
                    guard generation==epoch,validSession(info,device:current.device) else{throw URLError(.userAuthenticationRequired)}
                }catch{if generation==epoch{clear()}}
            }
            throw failure
        }
    }
    func sessionInfo()async throws->NativeSessionInfo{
        let current=try await ensureAccess(),epoch=generation
        do{
            let info=try JSONDecoder().decode(NativeSessionInfo.self,from:await transport.call("session",bearer:current.access))
            guard generation==epoch,credentials?.device==current.device,validSession(info,device:current.device)
            else{if generation==epoch{clear()};throw URLError(.userAuthenticationRequired)}
            return info
        }catch let failure as NativeHTTPError{
            if (failure.status==401||failure.status==404),generation==epoch,credentials?.access==current.access{clear()}
            throw failure
        }
    }
    func profile()async throws->NativeProfileInfo{
        guard spec.audience=="reader",spec.features.contains("community") else{throw URLError(.resourceUnavailable)}
        let profile=try await read("profile",as:NativeProfileInfo.self)
        guard profile.scope=="installation-profile",UUID(uuidString:profile.profileId) != nil,
              profile.displayName.utf16.count<=120,profile.bio.utf16.count<=2000 else{throw URLError(.badServerResponse)}
        return profile
    }
    func membership()async throws->NativeMembershipInfo{
        guard spec.audience=="reader",spec.features.contains("membership") else{throw URLError(.resourceUnavailable)}
        let info=try await read("membership",as:NativeMembershipInfo.self)
        guard info.siteId==spec.siteId,info.appId==spec.appId,info.specRevision==spec.revision,
              ["effective-access","unknown","no-effective-access"].contains(info.state) else{throw URLError(.badServerResponse)}
        return info
    }
    func protectedArticle(path:String)async throws->NativeProtectedArticle{
        guard spec.audience=="reader",spec.features.contains("membership"),spec.features.contains("articles"),
              safeNativeReaderPath(path,origin:spec.origin)==path else{throw URLError(.resourceUnavailable)}
        let article=try await read("protected-article",query:[URLQueryItem(name:"path",value:path)],as:NativeProtectedArticle.self)
        guard article.valid(spec:spec,expectedPath:path) else{throw URLError(.badServerResponse)}
        return article
    }
    func protectedPodcasts(page:Int)async throws->ProtectedPodcastPage{
        guard spec.audience=="reader",spec.features.contains("membership"),spec.features.contains("podcasts"),
              page>=1,page<=500 else{throw URLError(.resourceUnavailable)}
        let result=try await read("protected-podcasts",query:[URLQueryItem(name:"page",value:String(page))],as:ProtectedPodcastPage.self)
        guard result.siteId==spec.siteId,result.appId==spec.appId,result.origin==spec.origin,
              result.specRevision==spec.revision,!result.offlineAllowed,result.episodes.count<=20,
              (result.nextPage.map{$0==page+1&&$0<=500} ?? true),result.episodes.allSatisfy({$0.valid})
        else{throw URLError(.badServerResponse)}
        return result
    }
    func protectedAudio(episode:ProtectedPodcastEpisode,offset:Int64,length:Int64)async throws->Data{
        guard spec.audience=="reader",spec.features.contains("membership"),spec.features.contains("podcasts"),episode.valid else{throw URLError(.resourceUnavailable)}
        let current=try await ensureAccess(),epoch=generation
        do{
            let bytes=try await transport.protectedRange(id:episode.id,revision:episode.revision,mime:episode.mime,total:episode.size,offset:offset,length:length,bearer:current.access)
            guard generation==epoch,credentials?.device==current.device else{throw URLError(.cancelled)}
            return bytes
        }catch let failure as NativeHTTPError{
            if (failure.status==401||failure.status==404),generation==epoch,credentials?.access==current.access {
                _=try? await sessionInfo()
            }
            throw failure
        }
    }
    func logout()async->Bool{
        if credentials==nil{clear();return true}
        let epoch=generation
        var revoked=false
        do{
            let current=try await ensureAccess()
            let reply=try JSONDecoder().decode(NativeRevokeResponse.self,from:await transport.call("logout",body:try JSONEncoder().encode(NativeEmptyRequest()),bearer:current.access))
            revoked=reply.revoked
        }catch{}
        if generation==epoch{clear()}
        return revoked
    }
}

@MainActor final class NativeAccountController:NSObject,ObservableObject,ASWebAuthenticationPresentationContextProviding{
    @Published private(set) var status="Not signed in."
    @Published private(set) var connected=false
    @Published private(set) var busy=false
    @Published private(set) var profile:NativeProfileInfo?
    @Published private(set) var membership:NativeMembershipInfo?
    let spec:FrozenSpec
    let native:NativeAppleSession?
    private var browser:ASWebAuthenticationSession?
    private var anchor:ASPresentationAnchor?
    private var generation=UUID()
    init(spec:FrozenSpec){self.spec=spec;native=try? NativeAppleSession(spec:spec);super.init()}

    func presentationAnchor(for session:ASWebAuthenticationSession)->ASPresentationAnchor{anchor ?? ASPresentationAnchor()}
    func signIn()async{
        guard !busy,!connected,let native=native,let scheme=spec.iosId,
              let window=UIApplication.shared.connectedScenes.compactMap({$0 as? UIWindowScene})
                .filter({$0.activationState == .foregroundActive}).flatMap({$0.windows}).first(where:{$0.isKeyWindow})
        else{status="Sign-in is unavailable.";return}
        let epoch=UUID();generation=epoch;busy=true;status="Opening secure sign-in…";anchor=window
        do{
            let url=try await native.begin()
            guard generation==epoch else{return}
            let browser=ASWebAuthenticationSession(url:url,callbackURLScheme:scheme){[weak self] url,error in
                Task{ @MainActor [weak self] in await self?.finishSignIn(url:url,failed:error != nil,epoch:epoch) }
            }
            self.browser=browser;browser.presentationContextProvider=self
            browser.prefersEphemeralWebBrowserSession=false
            guard browser.start()else{throw URLError(.resourceUnavailable)}
        }catch{
            guard generation==epoch else{return}
            await native.cancelLogin();browser=nil;anchor=nil;busy=false;status="Sign-in unavailable. Try again."
        }
    }
    private func finishSignIn(url:URL?,failed:Bool,epoch:UUID)async{
        guard generation==epoch,let native=native else{return}
        browser=nil;anchor=nil
        do{
            guard !failed,let url=url else{throw URLError(.cancelled)}
            _=try await native.complete(url)
            guard generation==epoch else{return}
            connected=true;busy=false;status="Signed in. Account access verified."
            await reload()
        }catch{
            guard generation==epoch else{return}
            await native.cancelLogin();busy=false;connected=false;profile=nil;membership=nil;status="Sign-in canceled or unavailable."
        }
    }
    func cancelSignIn()async{
        guard busy,!connected else{return}
        generation=UUID();browser?.cancel();browser=nil;anchor=nil
        await native?.cancelLogin();busy=false;status="Sign-in canceled."
    }
    func reload()async{
        guard connected,!busy,let native=native else{return}
        let epoch=generation;busy=true;profile=nil;membership=nil
        do{
            _=try await native.sessionInfo()
            var nextProfile:NativeProfileInfo?=nil
            var nextMembership:NativeMembershipInfo?=nil
            if spec.audience=="reader"&&spec.features.contains("community"){nextProfile=try? await native.profile()}
            if spec.audience=="reader"&&spec.features.contains("membership"){nextMembership=try? await native.membership()}
            let active=await native.hasSession()
            guard generation==epoch else{return}
            connected=active;profile=active ? nextProfile:nil;membership=active ? nextMembership:nil
            status=connected ? "Account access checked." : "Sign in again."
        }catch{
            guard generation==epoch else{return}
            connected=await native.hasSession();profile=nil;membership=nil
            status=connected ? "Account data unavailable. Refresh to retry." : "Sign in again."
        }
        if generation==epoch{busy=false}
    }
    func logout()async{
        guard !busy,let native=native else{return}
        generation=UUID();busy=true;profile=nil;membership=nil
        let revoked=await native.logout()
        connected=false;busy=false
        status=revoked ? "Signed out." : "Signed out locally; server revocation was not confirmed."
    }
}

struct NativeAccountView:View{
    @ObservedObject var account:NativeAccountController
    var body:some View{
        List{
            Text(account.status)
            if account.connected{
                if let profile=account.profile{
                    Section("Profile"){Text(profile.displayName);if let handle=profile.handle{Text("@"+handle)};Text(profile.bio)}
                }
                if let membership=account.membership{
                    Section("Membership"){Text(membership.state=="effective-access" ? "Effective access" : membership.state=="unknown" ? "Access not confirmed" : "No effective membership access")}
                }
                if account.spec.audience=="reader"&&account.spec.features.contains("membership")&&account.spec.features.contains("articles"){
                    NavigationLink("Open member article",destination:MemberArticlePathView(account:account))
                }
                if account.spec.audience=="reader"&&account.spec.features.contains("membership")&&account.spec.features.contains("podcasts"){
                    NavigationLink("Member podcasts",destination:ProtectedPodcastView(account:account))
                }
                Button("Refresh account"){Task{await account.reload()}}.disabled(account.busy)
                Button("Sign out"){Task{await account.logout()}}.disabled(account.busy)
            }else{
                Button("Sign in securely"){Task{await account.signIn()}}.disabled(account.busy)
                if account.busy{Button("Cancel sign-in"){Task{await account.cancelSignIn()}}}
            }
        }.navigationTitle("Account")
    }
}
`
