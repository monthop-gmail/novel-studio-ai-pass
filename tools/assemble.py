#!/usr/bin/env python3
"""รวมคลิปรายฉากจากหลายคน (Veo / อื่น ๆ) เป็นวิดีโอเดียว: เรียงตาม project.json, ปิดเสียงคลิป, ใส่เสียงบรรยายชุดเดียว และซับไทย

  python3 tools/assemble.py projects/scifi-teacher/project.json \
      --clips work/scifi-teacher/clips [--tts edge | --narration DIR_หรือ_ไฟล์] [--out ไฟล์.mp4]

คลิปของฉาก: ไฟล์ในโฟลเดอร์ --clips ที่ชื่อขึ้นต้นด้วยรหัสฉาก เช่น S03_veo_01.mp4 (มีหลายไฟล์ใช้ตัวท้ายสุดตามชื่อ
หรือระบุเองด้วย --pick S03=S03_veo_02.mp4) ฉากที่ยังไม่มีคลิปจะเป็นจอดำมีข้อความ "ยังไม่มีคลิป" — รวมได้ตั้งแต่ยังส่งไม่ครบ

เสียงบรรยาย (เลือกอย่างเดียว):
  --tts edge          เสียงสังเคราะห์ชั่วคราวรายฉาก (ต้องมี pip install edge-tts) ฉากยืดตามความยาวเสียง
  --narration DIR     โฟลเดอร์ไฟล์เสียงรายฉาก S01.wav/.mp3/.m4a … ฉากยืดตามความยาวเสียง
  --narration FILE    ไฟล์เสียงเดียวทั้งเรื่อง วางตั้งแต่วินาทีแรก ฉากยาวคงที่ตาม scene_sec
  --voice clip        ใช้เสียงพูดจากคลิปเอง (Veo ที่ให้ครูพูด) ฉากยาวเท่าคลิป ปรับความดังทุกคลิปให้เท่ากัน
  (ไม่ใส่)            ไม่มีเสียงบรรยาย มีแต่ซับ

ฟอนต์ซับ: Sarabun ใน --fonts (ค่าเริ่มต้น .work/fonts) ดู tools/get_fonts.sh
"""
import argparse, asyncio, glob, hashlib, json, os, re, subprocess, sys, datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument("project")
ap.add_argument("--clips", help="โฟลเดอร์คลิปรายฉาก (ค่าเริ่มต้น work/<id>/clips)")
ap.add_argument("--pick", action="append", default=[], help="เลือกไฟล์ของฉากเอง เช่น S03=S03_veo_02.mp4")
ap.add_argument("--tts", choices=["edge", "elevenlabs"],
                help="elevenlabs = เสียงโคลนจาก ElevenLabs (อ่าน ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID จาก .env)")
ap.add_argument("--el-voice-var", default="ELEVENLABS_VOICE_ID",
                help="ชื่อตัวแปรใน .env ที่เก็บ voice_id เช่น ELEVENLABS_VOICE_ID_FEMALE (เก็บหลายเสียงไว้ใน .env แล้วเลือกตอนรัน)")
ap.add_argument("--el-model", default="eleven_v4", help="โมเดล ElevenLabs ที่รองรับภาษาไทย: eleven_v4 (ค่าเริ่มต้น), eleven_v4_turbo, eleven_v3")
ap.add_argument("--el-speed", type=float, default=1.0, help="ความเร็วเสียง ElevenLabs 0.7–1.2")
ap.add_argument("--el-stability", type=float, default=0.5)
ap.add_argument("--tts-voice", default="th-TH-NiwatNeural")
ap.add_argument("--rate", default="-5%")
ap.add_argument("--narration")
ap.add_argument("--voice", choices=["clip"], help="clip = ใช้เสียงพูดจากคลิป Veo แทนเสียงบรรยาย")
ap.add_argument("--max-clip-sec", type=float, default=10.0)
ap.add_argument("--clip-audio", type=float, default=0.0, help="ความดังเสียงจากคลิป 0–1 (ค่าเริ่มต้น 0 = ปิด)")
ap.add_argument("--no-subs", action="store_true")
ap.add_argument("--no-closing", action="store_true", help="ไม่ใส่การ์ดปิดท้ายจาก project.closing")
ap.add_argument("--fonts", default=os.path.join(ROOT, ".work", "fonts"))
ap.add_argument("--out")
A = ap.parse_args()

P = json.load(open(A.project, encoding="utf-8"))
PID = P.get("id") or os.path.basename(os.path.dirname(os.path.abspath(A.project)))
SEC = float(P.get("scene_sec", 5))
W, H = (1080, 1920) if str(P.get("aspect", "16:9")).startswith("9:16") else (1920, 1080)
FPS, SR = 30, 48000
CLIPS = A.clips or os.path.join(ROOT, "work", PID, "clips")
OUTD = os.path.join(ROOT, "work", PID, "out")
WORK = os.path.join(OUTD, "_work")
os.makedirs(WORK, exist_ok=True)
PICK = dict(p.split("=", 1) for p in A.pick)


def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode:
        sys.exit(f"คำสั่งล้มเหลว: {' '.join(cmd[:8])}…\n{r.stderr[-1500:]}")
    return r.stdout


def probe(p):
    return float(run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p]).strip() or 0)


def has_audio(p):
    return bool(run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", p]).strip())


def find_clip(sid):
    if sid in PICK:
        p = PICK[sid] if os.path.isabs(PICK[sid]) else os.path.join(CLIPS, PICK[sid])
        if not os.path.exists(p):
            sys.exit(f"--pick {sid}: ไม่พบ {p}")
        return p
    c = sorted(f for f in glob.glob(os.path.join(CLIPS, f"{sid}*"))
               if re.match(rf"{re.escape(sid)}(_|\.)", os.path.basename(f)) and f.lower().endswith((".mp4", ".webm", ".mov", ".m4v")))
    return c[-1] if c else None


# ------------------------------------------------------------------ เสียงบรรยาย
async def tts_one(text, out):
    import edge_tts
    tmp = out + ".mp3"
    await edge_tts.Communicate(text, A.tts_voice, rate=A.rate).save(tmp)
    run(["ffmpeg", "-y", "-i", tmp, "-ar", str(SR), "-ac", "1", out])
    os.remove(tmp)


def load_env():
    """อ่าน .env ของโปรเจกต์ (ไม่พิมพ์ค่าออกมา) ตัวแปรสภาพแวดล้อมจริงมีลำดับก่อน"""
    env = {}
    f = os.path.join(ROOT, ".env")
    if os.path.exists(f):
        for line in open(f, encoding="utf8"):
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    env.update({k: v for k, v in os.environ.items() if k.startswith("ELEVENLABS_")})
    return env


def elevenlabs_one(text, wav, key, vid):
    import json as _json, urllib.request, urllib.error
    body = {"text": text, "model_id": A.el_model, "language_code": "th",
            "voice_settings": {"stability": A.el_stability, "similarity_boost": 0.8, "speed": A.el_speed}}
    req = urllib.request.Request(f"https://api.elevenlabs.io/v1/text-to-speech/{vid}?output_format=mp3_44100_128",
                                 data=_json.dumps(body).encode(), method="POST",
                                 headers={"xi-api-key": key, "Content-Type": "application/json", "Accept": "audio/mpeg"})
    try:
        mp3 = urllib.request.urlopen(req, timeout=120).read()
    except urllib.error.HTTPError as e:
        sys.exit(f"ElevenLabs ตอบ {e.code}: {e.read()[:300].decode('utf8', 'replace')}")
    tmp = wav + ".mp3"
    open(tmp, "wb").write(mp3)
    run(["ffmpeg", "-y", "-i", tmp, "-ar", str(SR), "-ac", "2", wav])
    os.remove(tmp)


def narration_per_scene():
    """คืน {sid: ไฟล์เสียง} หรือ {} ถ้าไม่ได้ใช้เสียงรายฉาก"""
    out = {}
    if A.tts == "edge":
        try:
            import edge_tts  # noqa: F401
        except ImportError:
            sys.exit("--tts edge ต้องติดตั้ง edge-tts ก่อน: pip install edge-tts")
        for s in P["scenes"]:
            if not s.get("say", "").strip():
                continue  # ฉากที่ไม่มีบทบรรยาย เช่น hook ที่มีแต่ข้อความบนจอ
            key = hashlib.sha1(repr((s["say"], A.tts_voice, A.rate)).encode()).hexdigest()[:12]
            wav = os.path.join(WORK, f"tts_{key}.wav")
            if not os.path.exists(wav):
                asyncio.run(tts_one(s["say"], wav))
            out[s["id"]] = wav
    elif A.tts == "elevenlabs":
        env = load_env()
        key, vid = env.get("ELEVENLABS_API_KEY"), A.tts_voice if A.tts_voice != "th-TH-NiwatNeural" else env.get(A.el_voice_var)
        if not key or not vid:
            sys.exit(f"--tts elevenlabs ต้องมี ELEVENLABS_API_KEY และ {A.el_voice_var} ใน .env (หรือ --tts-voice <voice_id>)")
        for s in P["scenes"]:
            if not s.get("say", "").strip():
                continue
            h = hashlib.sha1(repr((s["say"], vid, A.el_model, A.el_speed, A.el_stability)).encode()).hexdigest()[:12]
            wav = os.path.join(WORK, f"el_{h}.wav")
            if not os.path.exists(wav):
                elevenlabs_one(s["say"], wav, key, vid)
                print(f"  สังเคราะห์เสียง {s['id']} (ElevenLabs {A.el_model})")
            out[s["id"]] = wav
    elif A.narration and os.path.isdir(A.narration):
        for s in P["scenes"]:
            c = [f for f in glob.glob(os.path.join(A.narration, f"{s['id']}.*")) if f.lower().endswith((".wav", ".mp3", ".m4a", ".ogg", ".flac"))]
            if c:
                out[s["id"]] = c[0]
            else:
                print(f"  ! {s['id']}: ไม่มีไฟล์เสียงใน {A.narration} — ฉากนี้เงียบ")
    return out


# ------------------------------------------------------------------ ภาพรายฉาก
def render_scene(src, out, sec, voice=False, silent=False):
    """silent=True: ฉากที่ไม่มีบทพูด ไม่ใช้เสียงจากคลิป (Veo ชอบเติมเสียงพูดเองแม้สั่งให้เงียบ)"""
    """คลิปหนึ่งฉาก → ยาว sec วินาทีพอดี ขนาด W×H มีแทร็กเสียง (เสียงคลิปตาม --clip-audio หรือเงียบ)"""
    frames = max(int(round(sec * FPS)), 2)
    if src:
        dur = probe(src) or sec
        slow = min(max(sec / dur, 1.0), 1.5)  # ช้าลงได้ไม่เกิน 1.5 เท่า ที่เหลือค้างเฟรมสุดท้าย
        vf = (f"setpts={slow:.4f}*PTS,fps={FPS},scale={W}:{H}:force_original_aspect_ratio=increase:flags=lanczos,"
              f"crop={W}:{H},tpad=stop_mode=clone:stop_duration={sec:.2f},format=yuv420p")
        inp = ["-i", src]
        if voice and has_audio(src) and not silent:
            # เสียงพูดของแต่ละคลิปดังไม่เท่ากัน ปรับทีละคลิปก่อน แล้วค่อยปรับรวมอีกรอบตอนท้าย
            af = f"loudnorm=I=-16:TP=-2:LRA=11,aresample={SR},aformat=channel_layouts=stereo,apad"
            amap = ["-map", "0:v", "-map", "0:a", "-af", af]
        elif A.clip_audio > 0 and has_audio(src) and not silent:
            af = f"atempo={1 / slow:.4f},volume={A.clip_audio},apad,aresample={SR},aformat=channel_layouts=stereo"
            amap = ["-map", "0:v", "-map", "0:a", "-af", af]
        else:
            inp += ["-f", "lavfi", "-i", f"anullsrc=r={SR}:cl=stereo"]
            amap = ["-map", "0:v", "-map", "1:a"]
    else:
        vf = "format=yuv420p"
        inp = ["-f", "lavfi", "-i", f"color=c=0x0b0f19:s={W}x{H}:r={FPS}", "-f", "lavfi", "-i", f"anullsrc=r={SR}:cl=stereo"]
        amap = ["-map", "0:v", "-map", "1:a"]
    run(["ffmpeg", "-y", *inp, *amap, "-vf", vf, "-frames:v", str(frames), "-t", f"{sec:.3f}",
         "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-r", str(FPS),
         "-c:a", "aac", "-b:a", "160k", "-ar", str(SR), "-ac", "2", out])


# ------------------------------------------------------------------ ซับ
def ts(t):
    return f"{int(t // 3600)}:{int(t % 3600 // 60):02d}:{t % 60:05.2f}"


def split_lines(text, maxlen):
    words, lines, cur = re.split(r"(\s+)", text), [], ""
    for w in words:
        if len(cur) + len(w) > maxlen and cur.strip():
            lines.append(cur.strip()); cur = ""
        cur += w
    if cur.strip():
        lines.append(cur.strip())
    return lines


def sub_events(text, start, end, maxlen):
    """ข้อความยาวแบ่งเป็นช่วงละไม่เกิน 2 บรรทัด เวลาตามสัดส่วนความยาว"""
    lines = split_lines(text, maxlen)
    pages = [lines[i:i + 2] for i in range(0, len(lines), 2)]
    total = sum(len("".join(p)) for p in pages) or 1
    t, ev = start, []
    for p in pages:
        d = (end - start) * len("".join(p)) / total
        ev.append((t, t + d, r"\N".join(x.replace("{", "(").replace("}", ")") for x in p)))
        t += d
    return ev


def write_ass(path, events, cards, tops=(), asks=()):
    vertical = H > W
    size, mv, maxlen = (64, 520, 22) if vertical else (60, 70, 40)
    L = ["[Script Info]", "ScriptType: v4.00+", f"PlayResX: {W}", f"PlayResY: {H}", "WrapStyle: 2", "", "[V4+ Styles]",
         "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, "
         "ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
         f"Style: Sub,Sarabun SemiBold,{size},&H00FFFFFF,&H000000FF,&H00101010,&H78000000,0,0,0,0,100,100,0,0,1,4,2,2,80,80,{mv},1",
         f"Style: Top,Sarabun Bold,{size + 14},&H00FFFFFF,&H000000FF,&H00101010,&H64000000,1,0,0,0,100,100,0,0,1,5,2,8,80,80,{int(H * (0.16 if vertical else 0.08))},1",
         f"Style: Ask,Sarabun Bold,{size + 10},&H0000E6FF,&H000000FF,&H00101010,&H64000000,1,0,0,0,100,100,0,0,1,5,2,2,80,80,{int(H * 0.22)},1",
         "Style: Card,Sarabun SemiBold,60,&H00C0C0C0,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,80,80,0,1",
         "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"]
    for s, e, text in events:
        for a, b, t in sub_events(text, s, e, maxlen):
            L.append(f"Dialogue: 0,{ts(a)},{ts(b)},Sub,,0,0,0,,{t}")
    for s, e, text in asks:
        L.append(f"Dialogue: 3,{ts(s)},{ts(e)},Ask,,0,0,0,," + "\\N".join(split_lines(text, maxlen - 6)[:3]))
    for s, e, text in tops:
        lines = split_lines(text.replace("{", "(").replace("}", ")"), maxlen - 6)[:3]
        L.append(f"Dialogue: 2,{ts(s)},{ts(e)},Top,,0,0,0,," + "\\N".join(lines))
    for s, e, text in cards:
        L.append(f"Dialogue: 1,{ts(s)},{ts(e)},Card,,0,0,0,,{text}")
    open(path, "w", encoding="utf-8").write("\n".join(L) + "\n")


# ------------------------------------------------------------------ main
def main():
    if A.voice == "clip" and (A.tts or A.narration):
        sys.exit("--voice clip ใช้คู่กับ --tts หรือ --narration ไม่ได้ (เลือกเสียงอย่างใดอย่างหนึ่ง)")
    voices = narration_per_scene()
    single = A.narration if A.narration and os.path.isfile(A.narration) else None
    parts, events, cards, tops, asks, t = [], [], [], [], [], 0.0
    missing = []
    print(f"{PID}: {len(P['scenes'])} ฉาก · {W}×{H} · คลิปจาก {os.path.relpath(CLIPS, ROOT)}")
    for s in P["scenes"]:
        sid = s["id"]
        clip = find_clip(s.get("reuse", sid))  # reuse: ฉากที่ใช้คลิปของฉากอื่นซ้ำ
        vdur = probe(voices[sid]) if sid in voices else 0
        base = float(s.get("sec", SEC))  # ฉากกำหนดความยาวเองได้ เช่น hook 3 วินาที
        sec = max(base, vdur + 0.6) if voices else base
        if A.voice == "clip" and clip and s.get("say", "").strip():
            sec = min(probe(clip) or SEC, A.max_clip_sec)  # ฉากยาวเท่าคลิป ไม่ยืด ไม่ตัดเสียงพูด
        part = os.path.join(WORK, f"{sid}.mp4")
        render_scene(clip, part, sec, voice=A.voice == "clip", silent=not s.get("say", "").strip())
        parts.append(part)
        if not clip:
            missing.append(sid)
            cards.append((t, t + sec, f"{sid} — ยังไม่มีคลิป"))
        if s.get("onscreen") and not A.no_subs:
            tops.append((t + 0.1, t + sec - 0.1, s["onscreen"]))
        say = s.get("sub") or s.get("say", "")  # sub: ข้อความซับที่ต่างจากคำอ่าน เช่น ตัวเลข
        if say and not A.no_subs:
            events.append((t + 0.2, t + max(vdur + 0.3, sec - 0.15), say) if vdur else (t + 0.1, t + sec - 0.1, say))
        print(f"  {sid} {sec:5.1f}s  {os.path.basename(clip) if clip else '(ยังไม่มีคลิป)'}{'  เสียง %.1fs' % vdur if vdur else ''}")
        s["_start"], s["_len"] = t, sec
        t += sec
    cl = P.get("closing") or {}
    if (cl.get("onscreen") or cl.get("question")) and not A.no_closing:
        # การ์ดปิดท้าย: ภาพสุดท้ายของคลิปสุดท้ายค้างไว้ + ข้อความ (ไม่มีเสียงพูด)
        sec = float(cl.get("sec", 4))
        part = os.path.join(WORK, "closing.mp4")
        last = parts[-1] if parts else None
        lastframe = os.path.join(WORK, "closing.png")
        if last:
            run(["ffmpeg", "-y", "-sseof", "-0.2", "-i", last, "-frames:v", "1", "-vf", "eq=brightness=-0.25", lastframe])
            run(["ffmpeg", "-y", "-loop", "1", "-i", lastframe, "-f", "lavfi", "-i", f"anullsrc=r={SR}:cl=stereo",
                 "-map", "0:v", "-map", "1:a", "-vf", f"fps={FPS},format=yuv420p", "-t", f"{sec:.3f}",
                 "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-r", str(FPS), "-c:a", "aac", "-b:a", "160k", "-ar", str(SR), "-ac", "2", part])
        else:
            render_scene(None, part, sec)
        parts.append(part)
        if cl.get("onscreen"):
            tops.append((t + 0.1, t + sec, cl["onscreen"]))
        if cl.get("question"):
            asks.append((t + 0.4, t + sec, cl["question"]))
        print(f"  ปิดท้าย {sec:4.1f}s")
        t += sec
    total = t

    lst = os.path.join(WORK, "concat.txt")
    open(lst, "w").write("".join(f"file '{os.path.basename(p)}'\n" for p in parts))
    joined = os.path.join(WORK, "joined.mp4")
    run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", joined])

    # เสียงบรรยาย: วางแต่ละฉากที่จุดเริ่มฉาก + 0.2 วินาที หรือไฟล์เดียวตั้งแต่ 0
    # เสียงของไฟล์ต่อ (joined) มีช่องว่างเล็ก ๆ ทุกรอยต่อฉาก (แทร็กเสียงแต่ละฉากสั้นกว่าภาพราว 0.9 วินาที)
    # ต้องเติมช่องว่างด้วยความเงียบตามเวลาจริง ไม่อย่างนั้นเสียงรวมจะสั้นกว่าวิดีโอ และเสียงบรรยายท้ายคลิปจะหาย
    inputs, labels = ["-i", joined], ["[base]"]
    filt = [f"[0:a]aresample={SR}:async=1:first_pts=0,aformat=channel_layouts=stereo,apad=whole_dur={total:.3f}[base]"]
    if voices:
        for i, s in enumerate(x for x in P["scenes"] if x["id"] in voices):
            inputs += ["-i", voices[s["id"]]]
            ms = int((s["_start"] + 0.2) * 1000)
            filt.append(f"[{i + 1}:a]aresample={SR},aformat=channel_layouts=stereo,adelay={ms}|{ms}[n{i}]")
            labels.append(f"[n{i}]")
    elif single:
        inputs += ["-i", single]
        filt.append(f"[1:a]aresample={SR},aformat=channel_layouts=stereo[n0]")
        labels.append("[n0]")
    filt.append(f"{''.join(labels)}amix=inputs={len(labels)}:normalize=0:duration=first,atrim=end={total:.3f},"
                f"loudnorm=I=-14:TP=-1.5:LRA=11,aresample={SR},aformat=channel_layouts=stereo[a]")

    vf = "null"
    if events or cards or tops or asks:
        ass = os.path.join(WORK, "subs.ass")
        write_ass(ass, events, cards, tops, asks)
        if not os.path.isdir(A.fonts):
            sys.exit(f"ไม่พบโฟลเดอร์ฟอนต์ {A.fonts} — รัน tools/get_fonts.sh หรือใส่ --fonts")
        vf = f"ass={ass}:fontsdir={A.fonts}"
    filt.insert(0, f"[0:v]{vf}[v]")

    out = A.out or os.path.join(OUTD, f"{PID}_{datetime.date.today():%Y%m%d}.mp4")
    base, ext = os.path.splitext(out)
    n = 2
    while os.path.exists(out):  # ไม่ทับไฟล์เดิม
        out = f"{base}_v{n}{ext}"; n += 1
    tmp = out + ".part.mp4"  # เขียนเสร็จค่อยเปลี่ยนชื่อ ถ้าพังกลางทางจะไม่เหลือไฟล์เสียชื่อจริง
    run(["ffmpeg", "-y", *inputs, "-filter_complex", ";".join(filt), "-map", "[v]", "-map", "[a]",
         "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
         "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-t", f"{total:.3f}", tmp])
    os.replace(tmp, out)
    print(f"✓ {os.path.relpath(out, ROOT) if out.startswith(ROOT) else out}  ({total:.1f} วินาที)")
    if missing:
        print(f"  ยังไม่มีคลิป {len(missing)} ฉาก: {' '.join(missing)}")


main()
