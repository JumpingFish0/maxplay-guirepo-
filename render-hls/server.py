import os, pathlib, subprocess, tempfile, time, threading, json, shutil, urllib.parse, http.server, secrets, signal, sys
ROOT=pathlib.Path(__file__).resolve().parent
PORT=int(os.environ.get("PORT","8080"))
BASE=(os.environ.get("RENDER_EXTERNAL_URL") or os.environ.get("PUBLIC_BASE") or f"http://127.0.0.1:{PORT}").rstrip("/")
# Public deployment is limited to the bundled, original demonstration.
WORK=pathlib.Path(tempfile.mkdtemp(prefix="maxplay-hls-"))
OUT=WORK/"hls"; OUT.mkdir()
LOCK=threading.RLock()
state={"phase":"idle","error":"","last":0.0,"browserPageConfirmed":False,"nonce":"","failedAt":0.0}
job=None
stop=threading.Event()
def ready():
    try:
        if state["phase"]!="running":return False
        p=OUT/"index.m3u8"
        if time.time()-p.stat().st_mtime>=25:return False
        text=p.read_text()
        segments=[line.strip() for line in text.splitlines() if line.startswith("seg-") and line.endswith(".ts")]
        return text.startswith("#EXTM3U") and len(segments)>=2 and all((OUT/name).is_file() for name in segments)
    except (OSError,UnicodeError):return False
def spawn(children,args,env):
    p=subprocess.Popen(args,env=env,stdout=subprocess.DEVNULL,stderr=sys.stderr)
    children.append(p);return p
def check(p,name):
    if p.poll() is not None:raise RuntimeError(name+" exited ("+str(p.returncode)+")")
def capture():
    children=[]
    try:
        for f in OUT.iterdir():f.unlink()
        profile=WORK/"browser";shutil.rmtree(profile,ignore_errors=True)
        sock=WORK/"pulse.sock";sock.unlink(missing_ok=True)
        runtime=WORK/"runtime";runtime.mkdir(mode=0o700,exist_ok=True)
        env=os.environ.copy();env.update(DISPLAY=":91",XDG_RUNTIME_DIR=str(runtime),PULSE_SERVER="unix:"+str(sock))
        x=spawn(children,["Xvfb",":91","-screen","0","426x240x24","-nolisten","tcp"],env)
        time.sleep(1);check(x,"Xvfb")
        pulse=spawn(children,["pulseaudio","--daemonize=no","--exit-idle-time=-1","-n","-L","module-native-protocol-unix socket="+str(sock),"-L","module-null-sink sink_name=maxplay rate=48000"],env)
        for _ in range(80):
            check(pulse,"PulseAudio")
            if sock.exists():break
            time.sleep(.1)
        subprocess.run(["pactl","set-default-sink","maxplay"],env=env,check=True,timeout=5)
        browser=spawn(children,["chromium","--disable-dev-shm-usage","--no-first-run","--no-default-browser-check","--disable-session-crashed-bubble","--autoplay-policy=no-user-gesture-required","--kiosk","--window-size=426,240","--user-data-dir="+str(profile),f"http://127.0.0.1:{PORT}/demo?nonce="+state["nonce"]],env)
        time.sleep(4);check(browser,"Chromium")
        deadline=time.monotonic()+25
        while not state["browserPageConfirmed"] and time.monotonic()<deadline:
            check(browser,"Chromium");time.sleep(.25)
        if not state["browserPageConfirmed"]:raise RuntimeError("Bundled browser page did not confirm loading")
        print("[MaxPlay HLS] Own browser demo loaded",flush=True)
        ff=spawn(children,["ffmpeg","-hide_banner","-loglevel","warning","-nostdin","-thread_queue_size","64","-f","x11grab","-draw_mouse","0","-framerate","8","-video_size","426x240","-i",":91.0","-thread_queue_size","64","-f","pulse","-i","maxplay.monitor","-vf","setpts=PTS-STARTPTS","-af","aresample=async=1000:first_pts=0","-fps_mode","vfr","-c:v","libx264","-threads","1","-preset","ultrafast","-tune","zerolatency","-pix_fmt","yuv420p","-b:v","240k","-maxrate","320k","-bufsize","640k","-g","16","-keyint_min","16","-sc_threshold","0","-c:a","aac","-b:a","64k","-ar","48000","-f","hls","-hls_time","2","-hls_list_size","6","-hls_flags","delete_segments+independent_segments+temp_file","-hls_start_number_source","epoch","-hls_segment_filename",str(OUT/"seg-%d.ts"),str(OUT/"index.m3u8")],env)
        with LOCK:state["phase"]="running"
        logged=False
        last_ready=time.monotonic()
        while not stop.is_set() and time.monotonic()-state["last"]<90:
            check(ff,"FFmpeg");check(browser,"Chromium");check(pulse,"PulseAudio")
            if ready():
                last_ready=time.monotonic()
                if not logged:
                    print("[MaxPlay HLS] HLS playlist generated",flush=True);logged=True
            elif time.monotonic()-last_ready>45:raise RuntimeError("HLS segments stalled")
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
        state.update(phase="starting",error="",browserPageConfirmed=False,nonce=secrets.token_urlsafe(24))
        job=threading.Thread(target=capture,daemon=True);job.start()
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
        if path=="/demo-ready":
            if self.client_address[0]=="127.0.0.1" and state["nonce"] and urllib.parse.parse_qs(p.query).get("nonce")==[state["nonce"]]:
                with LOCK:state["browserPageConfirmed"]=True
                return self.data({"ok":True})
            return self.data({"error":"forbidden"},status=403)
        if path in ("/","/health"):
            return self.data({"service":"Max Play HLS demo","phase":state["phase"],"ready":ready(),"browserPageConfirmed":state["browserPageConfirmed"],"error":state["error"],"catalog":BASE+"/catalog.json"})
        if path=="/catalog.json":
            start()
            return self.data({"ready":ready(),"phase":state["phase"],"channels":[{"id":"web-demo","name":"Max Play - teste próprio","category":"Ao vivo","url":BASE+"/hls/index.m3u8","format":"hls"}] if ready() else [],"error":state["error"]})
        if path.startswith("/hls/"):
            name=path.removeprefix("/hls/")
            if name=="index.m3u8" or (name.startswith("seg-") and name.endswith(".ts") and name[4:-3].isdigit()):
                if name=="index.m3u8":
                    start()
                    deadline=time.monotonic()+30
                    while not ready() and time.monotonic()<deadline:
                        if state["phase"]=="failed":break
                        time.sleep(.4)
                        start()
                else:
                    with LOCK:state["last"]=time.monotonic()
                if ready():
                    try:return self.data((OUT/name).read_bytes(),"application/vnd.apple.mpegurl" if name.endswith(".m3u8") else "video/mp2t")
                    except OSError:pass
                return self.data({"error":"HLS not ready","phase":state["phase"],"detail":state["error"]},status=503)
        return self.data({"error":"not found"},status=404)
    def log_message(self,*args):pass
def main():
    srv=http.server.ThreadingHTTPServer(("0.0.0.0",PORT),Handler)
    print("[MaxPlay HLS] service listening",PORT,flush=True)
    start()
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
