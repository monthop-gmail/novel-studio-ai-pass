// AI Pass Studio — อ่าน project.json แล้วแสดงสตอรีบอร์ด ใบงานรายฉาก และ prompt สำหรับ Gemini Enterprise (Nano Banana / Veo)
// ไม่มี build ไม่มี backend: ข้อมูลทั้งหมดมาจาก project.json สถานะงานเก็บใน localStorage ของเครื่องนั้นเท่านั้น
// ข้อความทุกช่องจาก project.json ใส่ด้วย textContent เสมอ (ไฟล์อาจมาจากคนอื่น)
'use strict';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const CHARS_PER_SEC = 10; // บทบรรยายไทยราว 600 ตัวอักษรต่อนาที
const STATUS = [['todo', 'ยังไม่เริ่ม'], ['doing', 'กำลังทำ'], ['sent', 'ส่งแล้ว'], ['ok', 'ตรวจผ่าน']];

let project = null;
let current = 0;
const shotOverride = {}; // sceneId → 'face' | 'broll' ที่ผู้ใช้สลับเอง

function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) e.append(kid.nodeType ? kid : String(kid));
  return e;
}

// append ที่ข้าม null/false (Element.append ของจริงจะแสดงคำว่า "null" เป็นตัวหนังสือ)
function add(parent, ...kids) { parent.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false)); }

function toast(text) {
  const t = $('toast'); t.textContent = text; t.classList.add('show');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 1400);
}

function copy(text, label) {
  const done = () => toast('คัดลอก' + (label ? ' ' + label : '') + 'แล้ว');
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, () => fallback());
  else fallback();
  function fallback() {
    const ta = el('textarea', { style: 'position:fixed;opacity:0' }); ta.value = text; document.body.append(ta);
    ta.select(); try { document.execCommand('copy'); done(); } catch (e) { alert(text); } ta.remove();
  }
}

// ---------- โหลดโปรเจกต์
const isStudent = () => params.get('student') === '1';

async function boot() {
  document.body.classList.toggle('student', isStudent());
  $('modeBtn').textContent = isStudent() ? '🧑‍🏫 โหมดครู/ทีม' : '🎒 โหมดนักเรียน';
  const src = params.get('p') || 'projects/scifi-teacher/project.json';
  try {
    const r = await fetch(src, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    load(await r.json(), src);
  } catch (e) {
    showNotice(`โหลด ${src} ไม่ได้ (${e.message}) — กด "เปิด project.json" เพื่อเลือกไฟล์จากเครื่อง`);
  }
}

function load(data, src) {
  if (!data || !Array.isArray(data.scenes) || !data.scenes.length) { showNotice('ไฟล์นี้ไม่ใช่ project.json ที่ใช้ได้ (ไม่มี scenes)'); return; }
  if (data.format && !String(data.format).startsWith('ai-pass-studio/')) showNotice('รูปแบบไฟล์ไม่ตรง (format: ' + data.format + ') อาจแสดงไม่ครบ');
  else hideNotice();
  project = data;
  project._base = src && src.includes('/') ? src.slice(0, src.lastIndexOf('/') + 1) : '';
  document.title = `${project.title || project.id} — AI Pass Studio`;
  $('projectTitle').textContent = `${project.title || project.id} · ${project.scenes.length} ฉาก · ${project.aspect || '16:9'}`;
  const want = params.get('scene');
  const idx = want ? project.scenes.findIndex((s) => s.id === want) : 0;
  current = idx >= 0 ? idx : 0;
  renderAll();
}

function showNotice(text) { const n = $('notice'); n.textContent = text; n.hidden = false; }
function hideNotice() { $('notice').hidden = true; }

$('fileInput').addEventListener('change', (ev) => {
  const f = ev.target.files[0]; if (!f) return;
  f.text().then((t) => { try { load(JSON.parse(t), ''); toast('เปิด ' + f.name); } catch (e) { showNotice('อ่าน JSON ไม่ได้: ' + e.message); } });
});

$('modeBtn').addEventListener('click', () => {
  if (isStudent()) params.delete('student'); else params.set('student', '1');
  if (project) params.set('scene', project.scenes[current].id);
  location.search = params.toString();
});

document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + b.dataset.tab));
}));

// ---------- สถานะงาน (เฉพาะเครื่องนี้)
const statusKey = (sid) => `aps:${project.id}:${sid}`;
const getStatus = (sid) => localStorage.getItem(statusKey(sid)) || 'todo';
function setStatus(sid, v) { localStorage.setItem(statusKey(sid), v); renderStrip(); renderTable(); }

// ---------- prompt
const byId = (id) => (project.characters || []).find((c) => c.id === id);
const castOf = (scene) => (scene.cast || []).map(byId).filter(Boolean);
// เสียง: 'narration' = ครูไม่พูด ใส่เสียงบรรยายชุดเดียวตอนรวม (ค่าเริ่มต้น) · 'veo' = ครูพูดเองในคลิป ใช้เสียงจาก Veo ตอนรวม
// อยู่ใน URL (?audio=veo) เพื่อให้ลิงก์ใบงานที่ส่งให้นักเรียนพกโหมดไปด้วย
const audioMode = () => (project.audio_lock ? project.audio || 'narration' : params.get('audio') || project.audio || 'narration');
const veoSec = () => (audioMode() === 'veo' ? 8 : project.scene_sec || 5);
const shotOf = (scene) => shotOverride[scene.id] || scene.shot || 'face';
const refUrl = (c) => (c && c.ref ? (/^(https?:|\/)/.test(c.ref) ? c.ref : project._base + c.ref) : null);

// ตัวหนังสือในภาพ: ห้ามทุกฉาก ยกเว้นฉากที่กำหนดคำไว้ใน scene.text (AI วาดคำที่ไม่ได้กำหนดเป็นตัวอักษรมั่ว)
function textRule(scene, video) {
  const words = scene.text || [];
  if (!words.length) {
    return video
      ? 'No text appears at any moment: any screens, signs, papers or surfaces show only shapes and pictures — no letters, numbers or characters of any language, no subtitles, no captions, no logos, no watermark.'
      : 'No text anywhere: any screens, signs, papers or surfaces show only shapes and pictures — no letters, numbers or characters of any language (Thai, English or invented), no subtitles, no logos, no watermark.';
  }
  const list = words.map((w) => `"${w}"`).join(', ');
  return `The ONLY text allowed${video ? ' at any moment' : ' in the image'} is these exact English words, spelled exactly like this, in clean bold sans-serif glowing 3D letters: ${list}. ` +
    'No other words, letters, numbers or characters of any language (no Thai, no invented letters), no subtitles, no captions, no logos, no watermark.';
}

function framePrompt(scene) {
  const people = castOf(scene).filter((c) => c.kind !== 'place');
  const places = castOf(scene).filter((c) => c.kind === 'place');
  const shot = shotOf(scene);
  return [
    `Create ONE still image, aspect ratio ${project.aspect || '16:9'}. This is the first frame of a ${veoSec()}-second video shot.`,
    `Shot: ${scene.camera || ''}.`,
    shot === 'broll' ? scene.broll : scene.action,
    ...people.map((c) => `${c.name}: ${c.prompt}`),
    ...places.map((c) => `Setting: ${c.prompt}`),
    people.some((c) => c.ref) ? 'Use the attached reference image(s): keep the face, hairstyle, facial hair, accessories and costume exactly the same as the reference.' : '',
    places.some((c) => c.ref) ? 'Use the attached setting reference image: keep the same buildings, materials, props and atmosphere (the camera angle may change).' : '',
    `Style: ${project.style}.`,
    ...(project.rules || []),
    textRule(scene, false)
  ].filter(Boolean).join('\n');
}

function videoPrompt(scene) {
  const shot = shotOf(scene);
  const hasPerson = castOf(scene).some((c) => c.kind !== 'place');
  const speak = audioMode() === 'veo';
  const voice = project.voice ? `Voice: ${project.voice}. Use exactly this same voice in every shot.` : '';
  return [
    `Animate the attached first-frame image into a ${veoSec()}-second shot. Keep every character, costume and the setting exactly as in the image.`,
    `Camera: ${scene.camera || ''}.`,
    `Action: ${shot === 'broll' ? scene.broll : scene.action}`,
    ...speechLines(scene, shot, hasPerson, speak, voice),
    textRule(scene, true),
    ...(project.rules || []),
    `Style: ${project.style}.`
  ].filter(Boolean).join('\n');
}

// project.speaker: 'presenter' = ตัวละครพูดกับกล้อง (ค่าเริ่มต้น) · 'narrator' = ผู้บรรยายนอกจอ ตัวละครในภาพไม่พูด
const SILENT = 'Audio: natural ambient sound only (wind, rustling leaves, distant birds or insects). Absolutely NO human voice of any kind: no speech in any language, no narration, no whispering, no humming, no singing, no music with lyrics.';

function speechLines(scene, shot, hasPerson, speak, voice) {
  const narrator = project.speaker === 'narrator';
  const quiet = hasPerson ? 'People on screen do NOT speak: mouths closed, natural small movements only.' : '';
  if (!speak) {
    return [narrator ? quiet : hasPerson ? 'The presenter does NOT speak: mouth closed or gently smiling, expressive hand gestures only (the Thai narration is added later in editing).' : '', SILENT];
  }
  if (!scene.say) return [quiet, SILENT];
  if (narrator) {
    return [quiet,
      'Spoken language: THAI (ภาษาไทย) only. Do not speak English or any other language, and do not make up words.',
      `Off-screen narrator voice-over reads this Thai sentence exactly, word for word, clearly at a natural moderate pace, then stays silent until the shot ends: "${scene.say}"`,
      'The narration is AUDIO ONLY: never write it on screen — no subtitles, no captions, no Thai or other letters anywhere in the picture.',
      scene.pronunciation ? `Pronunciation guide: ${scene.pronunciation}` : '', voice,
      'Audio: only the narrator\'s voice plus soft ambient sound effects. No other voices, no music with lyrics.'];
  }
  return [
    !hasPerson ? '' : shot === 'broll'
      ? `Voice-over (the presenter, off-screen) says in Thai, word for word: "${scene.say}"`
      : `The presenter looks at the camera and says in Thai, word for word, with natural lip-sync, finishing the sentence before the shot ends: "${scene.say}"`,
    hasPerson ? voice : '',
    'Audio: only the presenter\'s voice plus soft ambient sound effects. No other voices, no music with lyrics.'];
}

function refSheetPrompt(c) {
  return [
    `Create a character reference sheet, aspect ratio 16:9, plain neutral studio background.`,
    `${c.name}: ${c.prompt}`,
    c.sheet || 'Show the same person three times side by side: front view, three-quarter view, side profile. Full upper body, even lighting, sharp details of face, hair, facial hair, accessories and costume.',
    ...(project.rules || []),
    `Style: ${project.style}.`,
    'No text, no labels, no logos.'
  ].join('\n');
}

const fileName = (scene, tool) => `${scene.id}_${tool}_01.${tool === 'veo' ? 'mp4' : 'png'}`;
const sayDuration = (scene) => Math.round(((scene.say || '').replace(/\s/g, '').length / CHARS_PER_SEC) * 10) / 10;

// ---------- render
function renderAll() {
  renderStrip(); renderScene(); renderTable(); renderCharacters(); renderGlossary(''); renderHowto();
}

function renderStrip() {
  const strip = $('sceneStrip'); strip.innerHTML = '';
  project.scenes.forEach((s, i) => {
    strip.append(el('button', { class: 'chip' + (i === current ? ' active' : ''), onclick: () => { current = i; params.set('scene', s.id); history.replaceState(null, '', '?' + params); renderStrip(); renderScene(); } },
      el('b', {}, s.id), el('span', { class: 'dot s-' + getStatus(s.id) }), s.time || ''));
  });
}

function promptBox(label, text, copyLabel, file) {
  return el('div', { class: 'prompt-box' },
    el('div', { class: 'k' }, el('span', {}, label), el('button', { class: 'btn', onclick: () => copy(text, copyLabel) }, '📋 คัดลอก')),
    el('pre', {}, text),
    file ? el('div', { class: 'warn-line' }, 'บันทึกเป็น ', el('span', { class: 'filename' }, file)) : null);
}

function renderScene() {
  const s = project.scenes[current];
  const shot = shotOf(s);
  const dur = sayDuration(s);
  const sec = veoSec();
  const vertical = /^9:16/.test(project.aspect || '');

  const card = $('sceneCard'); card.innerHTML = '';
  add(card, 
    el('div', { class: 'scene-head' },
      el('h2', {}, s.id),
      el('div', {}, el('span', { class: 'tag' }, s.time || ''), el('span', { class: 'tag ' + shot }, shot === 'broll' ? 'B-roll / ข้ามไหล่' : 'เห็นหน้า'))),
    el('div', { class: 'monitor' + (vertical ? ' vertical' : '') }, el('div', { class: 'visual' }, s.visual || ''), el('div', { class: 'sub' }, s.say || '')),
    field('มุมกล้อง', s.camera),
    el('div', { class: 'field' }, el('div', { class: 'k' }, 'บทบรรยาย / ซับไตเติล'), el('div', { class: 'say' }, s.say || ''),
      dur > sec ? el('div', { class: 'warn-line' }, `⚠️ อ่านจริงราว ${dur} วินาที ยาวกว่าฉาก ${sec} วินาที — ตอนรวมคลิปฉากนี้จะถูกยืดตามเสียง หรือตัดบทให้สั้นลง`) : null),
    s.pronunciation ? field('คำอ่าน', s.pronunciation) : null,
    s.reuse ? el('div', { class: 'warn-line' }, `ฉากนี้ใช้คลิปของ ${s.reuse} ซ้ำ ไม่ต้องทำภาพหรือวิดีโอใหม่`) : null,
    s.onscreen ? field('ข้อความบนจอ (ใส่ตอนรวม ไม่อ่านออกเสียง)', s.onscreen) : null,
    s.text && s.text.length ? field('ตัวหนังสือที่ให้มีในภาพ (ฉากนี้เท่านั้น)', s.text.join(' · ')) : null,
    field('เสียงประกอบ (SFX)', s.sfx),
    s.gfx ? field('กราฟิกตอนตัดต่อ', s.gfx) : null,
    isStudent() ? null : el('div', { class: 'field' }, el('div', { class: 'k' }, 'สถานะ (บันทึกในเครื่องนี้)'), statusSelect(s)),
    isStudent() ? null : el('div', { class: 'field' },
      el('button', { class: 'btn', onclick: () => copy(studentLink(s), 'ลิงก์ใบงาน') }, '🔗 คัดลอกลิงก์ใบงานฉากนี้ให้นักเรียน')));

  const side = $('promptCard'); side.innerHTML = '';
  const refs = castOf(s).filter((c) => c.kind !== 'place');
  add(side, 
    el('h3', {}, isStudent() ? `ใบงาน ${s.id}` : 'prompt ของฉากนี้'),
    el('div', { class: 'toggle' },
      el('button', { class: shot === 'face' ? 'on' : '', onclick: () => { shotOverride[s.id] = 'face'; renderScene(); } }, '🙂 เห็นหน้า'),
      el('button', { class: shot === 'broll' ? 'on' : '', onclick: () => { shotOverride[s.id] = 'broll'; renderScene(); } }, '🎥 B-roll / ข้ามไหล่')),
    project.audio_lock ? null : el('div', { class: 'toggle' },
      el('button', { class: audioMode() === 'narration' ? 'on' : '', onclick: () => setAudio('narration') }, project.speaker === 'narrator' ? '🔇 ตัวละครไม่พูด (เสียงบรรยายใส่ทีหลัง)' : '🔇 ครูไม่พูด (เสียงบรรยายใส่ทีหลัง)'),
      el('button', { class: audioMode() === 'veo' ? 'on' : '', onclick: () => setAudio('veo') }, project.speaker === 'narrator' ? '🗣️ เสียงผู้บรรยายจาก Veo' : '🗣️ ครูพูดเอง (เสียง Veo)')),
    audioMode() === 'veo' ? el('div', { class: 'warn-line' }, 'Veo แนบเสียงต้นแบบไม่ได้ เสียงแต่ละคลิปจะคล้ายกันจากคำบรรยายเสียงเท่านั้น ถ้าเสียงต่างมาก ให้สร้างใหม่แล้วเลือกคลิปที่เสียงใกล้คลิปแรกที่สุด') : null,
    el('ol', { class: 'steps' },
      el('li', {}, 'ภาพต้นแบบตัวละคร: ',
        refs.some((c) => !c.ref)
          ? el('span', { class: 'warn-line' }, 'ยังไม่มี — ครูต้องทำภาพต้นแบบก่อน (แท็บ "ตัวละครและฉากหลัก")')
          : castOf(s).some((c) => c.ref)
            ? castOf(s).filter((c) => c.ref).map((c) => el('a', { href: refUrl(c), download: '', target: '_blank' }, `ดาวน์โหลด ${c.name}`))
            : 'ฉากนี้ไม่มีตัวละครหรือฉากหลักที่ต้องแนบ'),
      el('li', {}, 'เปิด Gemini Enterprise → แนบภาพต้นแบบ → วาง prompt ภาพเฟรมแรก (Nano Banana)'),
      el('li', {}, 'แนบภาพเฟรมแรกที่ได้ → วาง prompt วิดีโอ (Veo)'),
      el('li', {}, 'ตั้งชื่อไฟล์ตามที่กำหนด แล้วส่ง: ', project.submit ? el('b', {}, project.submit) : 'ตามช่องทางที่ครูกำหนด')),
    promptBox('① ภาพเฟรมแรก (Nano Banana)', framePrompt(s), 'prompt ภาพ', fileName(s, 'nanobanana')),
    promptBox('② วิดีโอ (Veo)', videoPrompt(s), 'prompt วิดีโอ', fileName(s, 'veo')),
    el('div', { class: 'check' }, el('div', { class: 'k field' }, 'เช็กก่อนส่ง'),
      ['หน้า ทรงผม หนวดเครา เครื่องประดับ และชุด ตรงกับภาพต้นแบบ',
       s.text && s.text.length ? `ตัวหนังสือสะกดถูก มีแค่ ${s.text.join(' · ')} ไม่มีคำอื่นหรือตัวอักษรมั่ว` : 'ไม่มีตัวหนังสือ ซับ หรือลายน้ำในวิดีโอ',
       audioMode() !== 'veo' ? 'ตัวละครไม่ได้พูด (เสียงบรรยายใส่ทีหลัง)'
         : project.speaker === 'narrator' ? 'เสียงผู้บรรยายพูดครบประโยค เสียงคล้ายคลิปของฉากก่อน ๆ ตัวละครในภาพไม่พูด'
         : 'ครูพูดครบประโยค เสียงคล้ายคลิปของฉากก่อน ๆ',
       'ยาวอย่างน้อย ' + veoSec() + ' วินาที', 'ตั้งชื่อไฟล์ถูกต้อง']
        .map((t) => el('label', {}, el('input', { type: 'checkbox' }), ' ' + t))));
}

function setAudio(v) {
  if (v === (project.audio || 'narration')) params.delete('audio'); else params.set('audio', v);
  history.replaceState(null, '', '?' + params); renderScene();
}

function field(k, v) { return v ? el('div', { class: 'field' }, el('div', { class: 'k' }, k), el('div', { class: 'v' }, v)) : null; }

function statusSelect(s) {
  const sel = el('select', { class: 'status', onchange: (e) => setStatus(s.id, e.target.value) },
    STATUS.map(([v, t]) => el('option', { value: v }, t)));
  sel.value = getStatus(s.id);
  return sel;
}

function studentLink(s) {
  const u = new URL(location.href);
  u.search = ''; if (params.get('p')) u.searchParams.set('p', params.get('p'));
  u.searchParams.set('student', '1'); u.searchParams.set('scene', s.id);
  if (params.get('audio')) u.searchParams.set('audio', params.get('audio'));
  return u.toString();
}

function renderTable() {
  const t = $('sceneTable'); t.innerHTML = '';
  t.append(el('tr', {}, ['ฉาก', 'เวลา', 'ภาพ', 'บทบรรยาย', 'ยาว (วิ)', 'มุม', 'สถานะ'].map((h) => el('th', {}, h))));
  const sec = project.scene_sec || 5;
  let total = 0;
  project.scenes.forEach((s, i) => {
    const d = sayDuration(s); total += Math.max(d, sec);
    t.append(el('tr', { class: 'click', onclick: (e) => { if (e.target.tagName === 'SELECT') return; current = i; renderStrip(); renderScene(); window.scrollTo({ top: 0, behavior: 'smooth' }); } },
      el('td', {}, el('b', {}, s.id)), el('td', {}, s.time || ''), el('td', {}, s.visual || ''), el('td', {}, s.say || ''),
      el('td', { style: d > sec ? 'color:var(--warn)' : '' }, String(d)), el('td', {}, shotOf(s) === 'broll' ? 'B-roll' : 'หน้า'),
      el('td', {}, statusSelect(s))));
  });
  t.append(el('tr', {}, el('td', { colspan: 4, style: 'text-align:right;color:var(--muted)' }, 'ความยาวโดยประมาณเมื่อฉากยืดตามเสียงบรรยาย'),
    el('td', { colspan: 3 }, `${Math.round(total)} วินาที`)));
}

function renderCharacters() {
  const g = $('charGrid'); g.innerHTML = '';
  for (const c of project.characters || []) {
    g.append(el('div', { class: 'card' },
      el('div', { class: 'tag' + (c.kind === 'place' ? '' : ' face') }, c.kind === 'place' ? 'ฉากหลัก' : 'ตัวละคร'),
      el('h3', {}, c.name), c.role ? el('div', { class: 'warn-line', style: 'color:var(--muted)' }, c.role) : null,
      c.ref ? el('img', { src: refUrl(c), alt: c.name }) : null,
      el('ul', {}, (c.anchors || []).map((a) => el('li', {}, a))),
      promptBox('prompt ประจำ (ห้ามแก้เอง)', c.prompt, 'prompt ' + c.name),
      c.kind === 'place' || c.ref ? null : promptBox('ทำภาพต้นแบบครั้งเดียว (Nano Banana) — ครู/ทีมทำ', refSheetPrompt(c), 'prompt ภาพต้นแบบ', `ref_${c.id}.png แล้วใส่ใน "ref" ของ project.json`)));
  }
  if (project.continuity && project.continuity.length) {
    g.append(el('div', { class: 'card' }, el('h3', {}, 'เทคนิคให้ต่อเนื่อง'), el('ul', {}, project.continuity.map((a) => el('li', {}, a)))));
  }
}

function renderGlossary(q) {
  const t = $('glossaryTable'); t.innerHTML = '';
  t.append(el('tr', {}, ['คำ', 'อ่านว่า', 'ความหมาย', 'น้ำเสียง', 'ฉาก'].map((h) => el('th', {}, h))));
  const ql = q.trim().toLowerCase();
  for (const g of project.glossary || []) {
    if (ql && !JSON.stringify(g).toLowerCase().includes(ql)) continue;
    t.append(el('tr', {}, el('td', {}, el('b', {}, g.term)), el('td', {}, g.say || ''), el('td', {}, g.meaning || ''), el('td', {}, g.tone || ''), el('td', {}, g.scenes || '')));
  }
}
$('glossarySearch').addEventListener('input', (e) => renderGlossary(e.target.value));

function renderHowto() {
  const h = $('howto'); h.innerHTML = '';
  const sec = project.scene_sec || 5;
  const sections = [
    ['ทำไมต้องทำตามขั้นตอนนี้', [
      'ถ้าแต่ละคนสั่ง Veo จากข้อความอย่างเดียว หน้าตัวละครจะไม่เหมือนกันเลย แม้ใช้ prompt เดียวกัน',
      'ถ้าให้ Veo พูดเอง น้ำเสียงจะเปลี่ยนทุกคลิป และตัวหนังสือไทยที่ AI ใส่มักเพี้ยน',
      'จึงให้ทุกฉากตั้งต้นจากภาพต้นแบบชุดเดียว ตัวละครไม่พูด และใส่เสียงบรรยายกับซับตอนรวมคลิป']],
    ['ครู / ทีม (ทำก่อนแจกงาน)', [
      'แท็บ "ตัวละครและฉากหลัก": ใช้ prompt ภาพต้นแบบสร้างภาพตัวละครครั้งเดียว เลือกภาพที่ดีที่สุด ใส่ชื่อไฟล์ใน "ref" ของ project.json',
      'แจกงาน 1 คนต่อ 1 ฉาก: เปิดฉากนั้นแล้วกด "คัดลอกลิงก์ใบงานฉากนี้ให้นักเรียน"',
      'กำหนดช่องทางส่งไฟล์ (เช่น โฟลเดอร์ Google Drive ของห้อง) ใส่ใน "submit" ของ project.json',
      'อัดเสียงบรรยายทั้งเรื่องชุดเดียว (คนเดียวพูดต่อเนื่อง) หรือใช้เสียงสังเคราะห์ชั่วคราว',
      'รวมคลิปด้วย tools/assemble.py: เรียงฉาก ปิดเสียง Veo ใส่เสียงบรรยาย และใส่ซับไทยให้อัตโนมัติ']],
    ['นักเรียน (ทำ 1 ฉาก)', [
      'เปิดลิงก์ใบงาน ดาวน์โหลดภาพต้นแบบตัวละคร',
      'Gemini Enterprise: แนบภาพต้นแบบ + วาง prompt ① ได้ภาพเฟรมแรก เลือกภาพที่หน้าเหมือนต้นแบบที่สุด',
      'แนบภาพเฟรมแรก + วาง prompt ② ได้วิดีโอ ' + sec + ' วินาที',
      'เช็กตามรายการในใบงาน ตั้งชื่อไฟล์ตามที่กำหนด แล้วส่ง',
      'อย่าแก้ prompt ตัวละครเอง ถ้าผลไม่ดีให้ลองใหม่ หรือสลับเป็นมุม B-roll / ข้ามไหล่']],
    ['กติกา', [
      'ห้ามแชร์บัญชี AiPASS แต่ละคนใช้สิทธิ์ของตัวเอง',
      'ห้ามสร้างหน้าคนจริงที่ไม่ได้ยินยอม และห้ามโคลนเสียงคนจริง',
      'ห้ามวางเอกสารหรือข้อมูลส่วนตัวลงในแชต AI',
      'คลิปที่เผยแพร่ ระบุในคำอธิบายว่าสร้างด้วย AI']]
  ];
  h.append(el('h2', {}, 'วิธีทำงานร่วมกัน: แบ่งกันทำคนละฉาก แล้วรวมเป็นคลิปเดียว'));
  for (const [title, items] of sections) h.append(el('h3', {}, title), el('ol', {}, items.map((i) => el('li', {}, i))));
}

boot();
