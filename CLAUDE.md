# CLAUDE.md

**คุยกับผู้ใช้เป็นภาษาไทยเสมอ**

## โปรเจกต์นี้คืออะไร

AI Pass Studio: ระบบทำคลิปสั้นแบบ "แบ่งกันทำคนละฉาก แล้วรวมเป็นคลิปเดียว" สำหรับคนที่มี Gemini Enterprise จากโครงการ AiPASS (Nano Banana ทำภาพ, Veo ทำวิดีโอ) ไม่ต้องมีเซิร์ฟเวอร์ GPU
ใช้ได้ทั้งห้องเรียน (ครูแจกฉากให้นักเรียน) และทีมเราเอง ต่อยอดจาก novel-studio และ skill `pdf-to-youtube-pipeline` ที่คุณครูทดลองใน Gemini Enterprise (14 ธ.ค. 2569)

ปัญหาที่ระบบนี้แก้ (เจอจริงตอนทดลอง):
- สั่ง Veo จากข้อความแยกกันทีละคลิป หน้าตัวละครไม่เหมือนกัน → ภาพต้นแบบชุดเดียว แล้วทุกฉากทำแบบ image-to-video
- Veo พูดเองทุกคลิป น้ำเสียงเปลี่ยนทุก 5 วินาที → ตัวละครไม่พูด ใช้เสียงบรรยายชุดเดียวตอนรวม
- ตัวหนังสือไทยที่ AI วาดเพี้ยน → ซับใส่ตอนรวมด้วย `tools/assemble.py`
- บทไทย 75 ตัวอักษรอ่านไม่ทันใน 5 วินาที (อ่านราว 10 ตัวอักษร/วินาที) → แอปเตือน และตัวรวมยืดฉากตามเสียง

## โครงสร้าง

```
index.html, app/          เว็บแอป AI Pass Studio (static ไม่มี build) อ่าน project.json
projects/scifi-teacher/   โปรเจกต์ตัวอย่าง (เผยแพร่ได้) แปลงจากเว็บแอปที่ Gemini สร้าง
skills/gemini/            skill สำหรับใส่ใน Gemini Enterprise ให้ส่งออก project.json
tools/assemble.py         รวมคลิปรายฉาก + เสียงบรรยาย + ซับไทย → mp4
tools/get_fonts.sh        ดาวน์โหลด Sarabun ลง .work/fonts
tools/content-git.sh      git ของ repo เนื้อหา
docs/                     คู่มือครูและทีม
AI-RULES.md               กติกาใช้ AI ภายนอก (ชุดเดียวกับ novel-studio และ samathi-kru-short)
--- repo ส่วนตัว ---
inbox/                    ของดิบ: แชตที่ export จาก Gemini, เว็บแอปที่ Gemini สร้าง, โน้ต
private-projects/<id>/    โปรเจกต์ที่ยังเผยแพร่ไม่ได้
work/<id>/clips/          คลิปที่นักเรียน/ทีมส่ง (ไฟล์วิดีโอไม่ขึ้น git)
work/<id>/out/            ผลลัพธ์จาก assemble.py (ไม่ขึ้น git)
.github/ISSUE_TEMPLATE/   แบบฟอร์ม "งานฉาก"
.work/                    ไฟล์ชั่วคราวในเครื่อง (ฟอนต์, สคริปต์ตรวจ)
```

## สอง repo

- `.git` → `monthop-gmail/novel-studio-ai-pass` (**public**): ระบบและโปรเจกต์ตัวอย่างเท่านั้น `.gitignore` แบบ allowlist
- `.git-content` → `monthop-gmail/novel-studio-ai-pass-content` (**private**): `inbox/`, `private-projects/`, `work/`, `.github/` ใช้ `tools/content-git.sh`
- ห้ามขึ้น repo public: แชตที่ export (มี id ของ session), ลิงก์ session ของ Gemini Enterprise, ชื่อหรืองานของนักเรียน, ต้นฉบับนิยายหรือคำสอน, IP ภายใน, อีเมล
- โปรเจกต์ใหม่ที่จะให้อยู่ใน public ต้องเพิ่มบรรทัด `!/projects/<id>/` ใน `.gitignore` เอง (ตั้งใจ ไม่ให้หลุดขึ้นโดยบังเอิญ)

## project.json

รูปแบบ `ai-pass-studio/1` อธิบายเต็มใน `skills/gemini/ai-pass-studio.md` (skill ใช้ไฟล์เดียวกันเป็นสเปก)
- รหัสฉาก `S01, S02…` ใช้เป็นชื่อไฟล์คลิป `S03_veo_01.mp4` และชื่อไฟล์เสียงรายฉาก `S03.wav`
- `shot`: `face` | `broll`; `cast`: id ของ `characters` ที่อยู่ในฉาก; `ref`: path ภาพต้นแบบ เทียบกับโฟลเดอร์ของ project.json
- แก้ prompt ตัวละครที่ `characters[].prompt` ที่เดียว แอปประกอบ prompt ของทุกฉากจากตรงนั้น

## เว็บแอป

- `?p=<path project.json>` (ค่าเริ่มต้น projects/scifi-teacher/project.json), `?student=1&scene=S03` = ใบงานนักเรียน
- ข้อความจาก project.json ใส่ด้วย textContent เท่านั้น (ไฟล์อาจมาจากคนอื่น) และใช้ `add()` แทน `append()` เมื่อมีลูกที่อาจเป็น null
- สถานะงานเก็บใน localStorage ของเครื่องนั้น ไม่มี backend
- ทดสอบ: `node .work/jscheck/app-check.js . "?student=1&scene=S05"` (DOM จำลอง ไม่ใช่เบราว์เซอร์จริง) แล้วให้ผู้ใช้ลองในเบราว์เซอร์

## assemble.py

```
python3 tools/assemble.py projects/scifi-teacher/project.json --clips work/scifi-teacher/clips --tts edge
```
- ฉากที่ยังไม่มีคลิปเป็นจอดำมีป้าย รวมได้ตั้งแต่งานยังไม่ครบ
- เสียง: `--tts edge` (ชั่วคราว, ต้อง pip install edge-tts), `--narration DIR` (ไฟล์รายฉาก S01.wav…), `--narration FILE` (ไฟล์เดียว)
- `--voice clip`: ใช้เสียงพูดจากคลิป Veo เอง (โหมด "ครูพูดเอง" ในแอป `?audio=veo`) ฉากยาวเท่าคลิป และปรับความดังทีละคลิป Veo แนบเสียงต้นแบบไม่ได้ เสียงแต่ละคลิปจึงคุมได้แค่ด้วยคำบรรยายเสียง `voice` ใน project.json
- ตัวหนังสือในภาพ: ห้ามทุกฉาก ยกเว้นฉากที่มี `text` (รายการคำที่ต้องสะกดเป๊ะ) ถ้าให้ AI วาดตัวหนังสือโดยไม่กำหนดคำ จะได้ตัวไทยมั่ว (เจอในฉาก 4 รอบแรก) อย่าเปลี่ยนเจตนาของฉากเองโดยไม่ถามผู้ใช้
- ไม่ทับไฟล์เดิม (เติม `_v2`…) และเขียนผ่าน `.part.mp4`
- ต้องมี ffmpeg/ffprobe และฟอนต์ Sarabun ที่ `.work/fonts`
