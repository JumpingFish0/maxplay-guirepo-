import os, pathlib, subprocess, tempfile, time, threading, json, shutil, urllib.parse, urllib.request, http.server, secrets, signal, sys, re, hashlib
ROOT=pathlib.Path(__file__).resolve().parent
PORT=int(os.environ.get("PORT","8080"))
BASE=(os.environ.get("RENDER_EXTERNAL_URL") or os.environ.get("PUBLIC_BASE") or f"http://127.0.0.1:{PORT}").rstrip("/")
# Public deployment is limited to the bundled, original demonstration.
WORK=pathlib.Path(tempfile.mkdtemp(prefix="maxplay-hls-"))
OUT=WORK/"hls"; OUT.mkdir()
CLIP=WORK/"clip.webm"
DIRECT=WORK/"clip.mp4"
MODE=os.environ.get("CAPTURE_MODE","direct").lower()
if MODE not in ("direct","browser"):raise RuntimeError("Invalid capture mode")
SOURCE="https://upload.wikimedia.org/wikipedia/commons/3/3b/Big_Buck_Bunny_extract.ogv"
SOURCE_SHA1="af2dce060482b2d4590e25d7cb79baecc6f365c5"
def download_clip():
    raw=WORK/"clip.ogv"
    if raw.exists() and hashlib.sha1(raw.read_bytes()).hexdigest()==SOURCE_SHA1:return raw
    req=urllib.request.Request(SOURCE,headers={"User-Agent":"MaxPlayHLSTest/1.0 (licensed-video interoperability test; https://github.com/JumpingFish0/maxplay-guirepo-)"})
    with urllib.request.urlopen(req,timeout=20) as response:
        data=response.read(4000000)
    if hashlib.sha1(data).hexdigest()!=SOURCE_SHA1:raise RuntimeError("Open clip source download integrity check failed")
    raw.write_bytes(data)
    return raw
def prepare_clip():
    if CLIP.is_file() and CLIP.stat().st_size>1000:return
    raw=download_clip()
    temp=WORK/"clip.tmp.webm"
    subprocess.run(["ffmpeg","-hide_banner","-loglevel","error","-y","-threads","1","-i",str(raw),"-map","0:v:0","-map","0:a:0","-vf","scale=426:240:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1","-r","12","-c:v","libvpx","-threads","1","-deadline","realtime","-cpu-used","8","-b:v","240k","-c:a","libopus","-b:a","48k",str(temp)],check=True,timeout=120)
    temp.replace(CLIP)
    print("[MaxPlay HLS] Open licensed clip downloaded and prepared",flush=True)
def prepare_direct():
    if DIRECT.is_file() and DIRECT.stat().st_size>1000:return
    url="https://raw.githubusercontent.com/chintan9/Big-Buck-Bunny/master/BigBuckBunny720p30s.mp4"
    temp=WORK/"clip.tmp.mp4"
    req=urllib.request.Request(url,headers={"User-Agent":"MaxPlayHLSTest/1.0"})
    with urllib.request.urlopen(req,timeout=25) as response, temp.open("wb") as out:
        total=0
        while True:
            chunk=response.read(65536)
            if not chunk:break
            total+=len(chunk)
            if total>40000000:raise RuntimeError("HD test source exceeds size limit")
            out.write(chunk)
    r=subprocess.run(["ffprobe","-v","error","-show_entries","stream=codec_type,codec_name,width,height,avg_frame_rate,pix_fmt","-of","json",str(temp)],capture_output=True,text=True,timeout=15,check=True)
    streams=json.loads(r.stdout).get("streams",[])
    v=next((x for x in streams if x.get("codec_type")=="video"),{})
    a=next((x for x in streams if x.get("codec_type")=="audio"),{})
    if v.get("codec_name")!="h264" or v.get("width")!=1280 or v.get("height")!=720 or a.get("codec_name")!="aac":
        temp.unlink(missing_ok=True)
        raise RuntimeError("HD test source is not 720p H264/AAC")
    temp.replace(DIRECT)
    print("[MaxPlay HLS] HD source verified",json.dumps({"video":v,"audio":a}),flush=True)
LOCK=threading.RLock()
state={"phase":"idle","error":"","last":0.0,"browserPageConfirmed":False,"nonce":"","failedAt":0.0,"videoVerified":False,"audioVerified":False,"videoDetails":{}}
job=None
stop=threading.Event()
def playlist_ready():
    try:
        if state["phase"]!="running":return False
        p=OUT/"index.m3u8"
        if time.time()-p.stat().st_mtime>=40:return False
        text=p.read_text()
        segments=[line.strip() for line in text.splitlines() if line.startswith("seg-") and line.endswith(".ts")]
        return text.startswith("#EXTM3U") and len(segments)>=3 and all((OUT/name).is_file() for name in segments)
    except (OSError,UnicodeError):return False
def ready():
    return playlist_ready() and state["videoVerified"] and state["audioVerified"]
def verify_segment():
    paths=[line.strip() for line in (OUT/"index.m3u8").read_text().splitlines() if line.startswith("seg-") and line.endswith(".ts")]
    if not paths:return False
    result=subprocess.run(["ffprobe","-v","error","-count_packets","-show_entries","stream=codec_name,codec_type,width,height,nb_read_packets,pix_fmt","-of","json",str(OUT/paths[-1])],capture_output=True,text=True,timeout=10,check=True)
    streams=json.loads(result.stdout).get("streams",[])
    video=next((x for x in streams if x.get("codec_type")=="video"),{})
    audio=next((x for x in streams if x.get("codec_type")=="audio"),{})
    v=video.get("codec_name")=="h264" and int(video.get("nb_read_packets") or 0)>0 and video.get("width",0)>0 and video.get("height",0)>0
    a=audio.get("codec_name")=="aac" and int(audio.get("nb_read_packets") or 0)>0
    if v and a:
        decoded=subprocess.run(["ffmpeg","-v","error","-threads","1","-i",str(OUT/paths[-1]),"-map","0:v:0","-frames:v","1","-f","rawvideo","-pix_fmt","rgb24","-"],capture_output=True,timeout=12,check=True)
        frame=decoded.stdout
        v=len(frame)==video["width"]*video["height"]*3 and len(set(frame))>8
    with LOCK:
        state.update(videoVerified=v,audioVerified=a,videoDetails={"video":video,"audio":audio})
    return v and a
def spawn(children,args,env):
    p=subprocess.Popen(args,env=env,stdout=subprocess.DEVNULL,stderr=sys.stderr)
    children.append(p);return p
def check(p,name):
    if p.poll() is not None:raise RuntimeError(name+" exited ("+str(p.returncode)+")")
def capture():
    children=[]
    try:
        for f in OUT.iterdir():f.unlink()
        if MODE=="browser":
            prepare_clip()
            profile=WORK/"browser";shutil.rmtree(profile,ignore_errors=True)
            sock=WORK/"pulse.sock";sock.unlink(missing_ok=True)
            runtime=WORK/"runtime";runtime.mkdir(mode=0o700,exist_ok=True)
            env=os.environ.copy();env.update(DISPLAY=":91",XDG_RUNTIME_DIR=str(runtime),PULSE_SERVER="unix:"+str(sock))
            x=spawn(children,["Xvfb",":91","-screen","0","640x360x24","-nolisten","tcp"],env)
            time.sleep(1);check(x,"Xvfb")
            pulse=spawn(children,["pulseaudio","--daemonize=no","--exit-idle-time=-1","-n","-L","module-native-protocol-unix socket="+str(sock),"-L","module-null-sink sink_name=maxplay rate=48000"],env)
            for _ in range(80):
                check(pulse,"PulseAudio")
                if sock.exists():break
                time.sleep(.1)
            subprocess.run(["pactl","set-default-sink","maxplay"],env=env,check=True,timeout=5)
            browser=spawn(children,["chromium","--disable-dev-shm-usage","--disable-background-networking","--disable-component-update","--disable-sync","--disable-extensions","--disable-smooth-scrolling","--no-first-run","--disable-translate","--disable-features=Translate,TranslateUI","--no-default-browser-check","--disable-session-crashed-bubble","--autoplay-policy=no-user-gesture-required","--kiosk","--window-size=640,360","--window-position=0,0","--force-device-scale-factor=1","--start-fullscreen","--user-data-dir="+str(profile),f"http://127.0.0.1:{PORT}/demo?nonce="+state["nonce"]],env)
            time.sleep(4);check(browser,"Chromium")
            deadline=time.monotonic()+25
            while not state["browserPageConfirmed"] and time.monotonic()<deadline:
                check(browser,"Chromium");time.sleep(.25)
            if not state["browserPageConfirmed"]:raise RuntimeError("Bundled browser page did not confirm loading")
            print("[MaxPlay HLS] Licensed clip browser playback confirmed",flush=True)
            ff=spawn(children,["ffmpeg","-hide_banner","-loglevel","warning","-nostdin","-thread_queue_size","64","-f","x11grab","-draw_mouse","0","-framerate","8","-video_size","640x360","-i",":91.0","-thread_queue_size","64","-f","pulse","-i","maxplay.monitor","-map","0:v:0","-map","1:a:0","-filter_threads","1","-vf","fps=8,scale=426:240,setsar=1,format=yuv420p","-af","aresample=async=1000:first_pts=0","-r","8","-fps_mode","cfr","-c:v","libx264","-threads","1","-preset","ultrafast","-tune","zerolatency","-pix_fmt","yuv420p","-profile:v","baseline","-level:v","3.0","-b:v","180k","-maxrate","240k","-bufsize","480k","-g","32","-keyint_min","32","-force_key_frames","expr:gte(t,n_forced*4)","-sc_threshold","0","-c:a","aac","-ac","2","-b:a","48k","-ar","44100","-muxpreload","0","-muxdelay","0","-f","hls","-hls_time","4","-hls_list_size","8","-hls_delete_threshold","6","-hls_flags","delete_segments+independent_segments+temp_file","-hls_start_number_source","epoch","-hls_segment_filename",str(OUT/"seg-%d.ts"),str(OUT/"index.m3u8")],env)
        else:
            prepare_direct()
            ff=spawn(children,["ffmpeg","-hide_banner","-loglevel","warning","-nostdin","-re","-stream_loop","-1","-i",str(DIRECT),"-map","0:v:0","-map","0:a:0","-c","copy","-f","hls","-hls_time","6","-hls_list_size","8","-hls_delete_threshold","8","-hls_flags","delete_segments+independent_segments+temp_file","-hls_start_number_source","epoch","-hls_segment_filename",str(OUT/"seg-%d.ts"),str(OUT/"index.m3u8")],os.environ.copy())
        with LOCK:state["phase"]="running"
        logged=False
        last_ready=time.monotonic()
        while not stop.is_set() and time.monotonic()-state["last"]<90:
            check(ff,"FFmpeg")
            if MODE=="browser":check(browser,"Chromium");check(pulse,"PulseAudio")
            if playlist_ready():
                if not logged:
                    try:
                        if verify_segment():
                            print("[MaxPlay HLS] A/V verified ("+MODE+")",json.dumps(state["videoDetails"]),flush=True);logged=True
                    except (OSError,ValueError,subprocess.SubprocessError) as e:
                        print("[MaxPlay HLS] A/V probe retry",str(e)[:150],flush=True)
                if logged:last_ready=time.monotonic()
            if time.monotonic()-last_ready>60:raise RuntimeError("HLS video/audio validation or segments stalled")
            time.sleep(.5)
        with LOCK:state["phase"]="stopping"
    except Exception as e:
        with LOCK:state["error"]=str(e)[:200];state["phase"]="failed";state["failedAt"]=time.monotonic()
        print("[MaxPlay HLS] capture failed:",state["error"],flush=True)
    finally:
        for p in reversed(children):
            if p.poll() is None:p.terminate()
        for p in reversed(children):
            try:p.wait(timeout=3)
            except subprocess.TimeoutExpired:p.kill();p.wait()
        with LOCK:
            if state["phase"]!="failed":state["phase"]="idle"
def start():
    global job
    with LOCK:
        state["last"]=time.monotonic()
        if job and job.is_alive():return
        if state["phase"]=="failed" and state["last"]-state["failedAt"]<15:return
        state.update(phase="starting",error="",browserPageConfirmed=False,videoVerified=False,audioVerified=False,videoDetails={},nonce=secrets.token_urlsafe(24))
        job=threading.Thread(target=capture,daemon=True);job.start()

# Only fixed public broadcaster endpoints; no arbitrary URL proxy or credential use.
PUBLIC_CHANNELS=[
    {"id":"tvbrasil","name":"TV Brasil","category":"TV pública","url":"https://tvbrasil-stream.ebc.com.br/index.m3u8","format":"hls"},
    {"id":"tvcamara","name":"TV Câmara","category":"Legislativo","url":"https://stream3.camara.gov.br/tv1/manifest.m3u8","format":"hls"},
    {"id":"tvcultura","name":"TV Cultura","category":"Educação","url":"https://player-tvcultura.stream.uol.com.br/live/tvcultura.m3u8","format":"hls"}
]
PUBLIC_LOCK=threading.Lock()
PUBLIC_CACHE={"checked":0.0,"channels":[]}
def verify_public_channel(c):
    try:
        url=c["url"]
        for _ in range(3):
            if urllib.parse.urlsplit(url).scheme!="https":return False
            req=urllib.request.Request(url,headers={"User-Agent":"MaxPlay-HLS/1.0","Accept":"application/vnd.apple.mpegurl, application/x-mpegURL, */*"})
            with urllib.request.urlopen(req,timeout=5) as r:
                text=r.read(262145).decode("utf-8-sig")
                base=r.geturl()
            if len(text)>262144 or not text.startswith("#EXTM3U") or "#EXT-X-ENDLIST" in text:return False
            if "#EXT-X-KEY:" in text and re.search(r"#EXT-X-KEY:(?!METHOD=NONE)",text):return False
            if "#EXTINF:" in text and "#EXT-X-TARGETDURATION:" in text:
                return any(line.strip() and not line.startswith("#") for line in text.splitlines())
            lines=[x.strip() for x in text.splitlines()]
            variant=next((lines[i+1] for i,x in enumerate(lines[:-1]) if x.startswith("#EXT-X-STREAM-INF") and lines[i+1] and not lines[i+1].startswith("#")),None)
            if not variant:return False
            url=urllib.parse.urljoin(base,variant)
    except (OSError,ValueError,UnicodeError):
        return False
    return False
def public_channels():
    with PUBLIC_LOCK:
        if time.monotonic()-PUBLIC_CACHE["checked"]<120 and PUBLIC_CACHE["checked"]:return list(PUBLIC_CACHE["channels"])
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=3) as pool:
            checked=list(pool.map(verify_public_channel,PUBLIC_CHANNELS))
        channels=[dict(c) for c,ok in zip(PUBLIC_CHANNELS,checked) if ok]
        PUBLIC_CACHE.update(checked=time.monotonic(),channels=channels)
        print("[MaxPlay live catalog]",json.dumps({"valid":len(channels),"ids":[c["id"] for c in channels]}),flush=True)
        return list(channels)

class Handler(http.server.BaseHTTPRequestHandler):
    def data(self,body,ctype="application/json",status=200):
        if not isinstance(body,bytes):body=json.dumps(body).encode()
        self.send_response(status);self.send_header("Content-Type",ctype);self.send_header("Content-Length",str(len(body)));self.send_header("Cache-Control","no-store");self.send_header("Access-Control-Allow-Origin","*");
        if status==503:self.send_header("Retry-After","5")
        self.end_headers()
        try:self.wfile.write(body)
        except (BrokenPipeError,ConnectionResetError):pass
    def do_GET(self):
        p=urllib.parse.urlsplit(self.path);path=p.path
        if path=="/demo":
            if self.client_address[0]!="127.0.0.1" or urllib.parse.parse_qs(p.query).get("nonce")!=[state["nonce"]]:return self.data({"error":"private demo"},status=403)
            return self.data((ROOT/"demo.html").read_bytes(),"text/html; charset=utf-8")
        if path=="/demo-video":
            if self.client_address[0]!="127.0.0.1" or urllib.parse.parse_qs(p.query).get("nonce")!=[state["nonce"]]:return self.data({"error":"private demo"},status=403)
            if not CLIP.is_file():return self.data({"error":"clip not ready"},status=503)
            size=CLIP.stat().st_size
            a,b=0,size-1
            rng=self.headers.get("Range","")
            if rng:
                match=re.fullmatch(r"bytes=(\d+)-(\d*)",rng)
                if not match:
                    self.send_response(416);self.send_header("Content-Range",f"bytes */{size}");self.end_headers();return
                a=int(match.group(1));b=min(size-1,int(match.group(2))) if match.group(2) else size-1
                if a>b:
                    self.send_response(416);self.send_header("Content-Range",f"bytes */{size}");self.end_headers();return
            self.send_response(206 if rng else 200);self.send_header("Content-Type","video/webm");self.send_header("Accept-Ranges","bytes");self.send_header("Content-Length",str(b-a+1))
            if rng:self.send_header("Content-Range",f"bytes {a}-{b}/{size}")
            self.end_headers()
            try:
                with CLIP.open("rb") as file:
                    file.seek(a);remaining=b-a+1
                    while remaining:
                        chunk=file.read(min(65536,remaining))
                        if not chunk:break
                        self.wfile.write(chunk);remaining-=len(chunk)
            except (BrokenPipeError,ConnectionResetError):pass
            return
        if path=="/demo-ready":
            if self.client_address[0]=="127.0.0.1" and state["nonce"] and urllib.parse.parse_qs(p.query).get("nonce")==[state["nonce"]]:
                with LOCK:state["browserPageConfirmed"]=True
                return self.data({"ok":True})
            return self.data({"error":"forbidden"},status=403)
        if path in ("/","/health"):
            return self.data({"service":"Max Play HLS demo","mode":MODE,"attribution":"Big Buck Bunny (extract), Blender Foundation, CC BY 3.0, https://bigbuckbunny.org/","phase":state["phase"],"ready":ready(),"browserPageConfirmed":state["browserPageConfirmed"],"videoVerified":state["videoVerified"],"audioVerified":state["audioVerified"],"videoDetails":state["videoDetails"],"error":state["error"],"catalog":BASE+"/catalog.json"})
        if path=="/maxplay-catalog.json":
            original=json.loads((ROOT/"maxplay-catalog.json").read_text(encoding="utf-8"))
            available={c["id"]:c for c in public_channels()}
            rows=[]
            for entry in original:
                row=dict(entry)
                source=available.get(entry["id"])
                row["hlsAvailable"]=bool(source)
                if source:
                    row["url"]=source["url"]
                    row["format"]="hls"
                rows.append(row)
            return self.data({"channels":rows,"total":len(rows),"hlsAvailable":sum(1 for c in rows if c["hlsAvailable"]),"validation":"live playlist only; playback on device not tested"})
        if path in ("/catalog.json","/channels.json","/channels.m3u"):
            channels=public_channels()
            if path=="/channels.m3u":
                lines=["#EXTM3U"]
                for c in channels:
                    lines.extend(['#EXTINF:-1 group-title="'+c["category"]+'",'+c["name"],c["url"]])
                return self.data(("\n".join(lines)+"\n").encode(),"audio/x-mpegurl; charset=utf-8")
            return self.data({"ready":bool(channels),"mode":"direct-public-hls","channels":channels,"total":len(channels),"validation":"live playlist only; playback on device not tested"})
        if path=="/demo-catalog.json":
            start()
            return self.data({"ready":ready(),"mode":MODE,"phase":state["phase"],"channels":[{"id":"web-demo","name":"Max Play - vídeo aberto de teste","category":"Teste","url":BASE+"/hls/index.m3u8","format":"hls"}] if ready() else [],"error":state["error"]})
        if path.startswith("/hls/"):
            name=path.removeprefix("/hls/")
            if name=="index.m3u8" or (name.startswith("seg-") and name.endswith(".ts") and name[4:-3].isdigit()):
                if name=="index.m3u8":
                    start()
                    deadline=time.monotonic()+50
                    while not ready() and time.monotonic()<deadline:
                        if state["phase"]=="failed":break
                        time.sleep(.4)
                        start()
                else:
                    with LOCK:state["last"]=time.monotonic()
                if ready() or (name.endswith(".ts") and (OUT/name).is_file()):
                    try:
                        payload=(OUT/name).read_bytes()
                        if name.endswith(".m3u8"):
                            payload=payload.replace(b"#EXTM3U\n",b"#EXTM3U\n# Big Buck Bunny (excerpt), copyright 2008 Blender Foundation, https://bigbuckbunny.org/ , CC BY 3.0 https://creativecommons.org/licenses/by/3.0/\n",1)
                        return self.data(payload,"application/vnd.apple.mpegurl" if name.endswith(".m3u8") else "video/mp2t")
                    except OSError:pass
                return self.data({"error":"HLS not ready","phase":state["phase"],"detail":state["error"]},status=503)
        return self.data({"error":"not found"},status=404)
    def log_message(self,*args):pass
def main():
    srv=http.server.ThreadingHTTPServer(("0.0.0.0",PORT),Handler)
    print("[MaxPlay HLS] service listening",PORT,flush=True)
    threading.Thread(target=public_channels,daemon=True).start()
    def check_embed_connectivity():
        import socket
        host="api.embehub.site"
        try:
            socket.getaddrinfo(host,443,type=socket.SOCK_STREAM)
            print("[MaxPlay connectivity] DNS resolved",host,flush=True)
        except OSError as e:
            print("[MaxPlay connectivity] DNS failed",str(e)[:160],flush=True)
            return
        try:
            req=urllib.request.Request("https://"+host+"/",method="HEAD")
            with urllib.request.urlopen(req,timeout=8) as response:
                print("[MaxPlay connectivity] HTTP",response.status,flush=True)
        except urllib.error.HTTPError as e:
            print("[MaxPlay connectivity] HTTP",e.code,flush=True)
        except (OSError,ValueError) as e:
            print("[MaxPlay connectivity] connection failed",str(e)[:160],flush=True)
    threading.Thread(target=check_embed_connectivity,daemon=True).start()

    def close(*args):
        stop.set()
        threading.Thread(target=srv.shutdown,daemon=True).start()
    signal.signal(signal.SIGTERM,close);signal.signal(signal.SIGINT,close)
    try:srv.serve_forever()
    finally:
        srv.server_close()
        if job:job.join(timeout=15)
        shutil.rmtree(WORK,ignore_errors=True)
if __name__=="__main__":main()
