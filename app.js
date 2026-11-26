(() => {
  const $ = id => document.getElementById(id);
  const player = $('player');

  // ---------- Phrase picker ----------
  const store = {
    get(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } },
    set(k,v){ try{ localStorage.setItem(k,v); }catch(e){} }
  };
  let lang = store.get('lang') === 'en' ? 'en' : 'ru';
  let cat = null, phrase = null;

  function renderCats(){
    const cats = Object.keys(PHRASES[lang]);
    if(!cats.includes(cat)) cat = cats[0];
    $('cats').replaceChildren(...cats.map(c => {
      const b = document.createElement('button');
      b.textContent = c; b.setAttribute('aria-pressed', c === cat);
      b.onclick = () => { cat = c; renderCats(); };
      return b;
    }));
    renderList();
  }
  function renderList(){
    $('list').replaceChildren(...PHRASES[lang][cat].map(p => {
      const b = document.createElement('button');
      b.textContent = p; b.setAttribute('aria-pressed', p === phrase);
      b.onclick = () => pick(p);
      return b;
    }));
  }
  function pick(p){
    phrase = p;
    const s = $('say'); s.textContent = '«' + p + '»'; s.classList.remove('empty');
    renderList();
    $('s1').scrollIntoView({behavior:'smooth', block:'center'});
  }
  function setLang(l){
    lang = l; store.set('lang', l);
    $('lang-ru').setAttribute('aria-pressed', l === 'ru');
    $('lang-en').setAttribute('aria-pressed', l === 'en');
    renderCats();
  }
  $('lang-ru').onclick = () => setLang('ru');
  $('lang-en').onclick = () => setLang('en');
  $('dice').onclick = () => {
    const all = Object.entries(PHRASES[lang]).flatMap(([c, ps]) => ps.map(p => [c, p]));
    const [c, p] = all[Math.floor(Math.random() * all.length)];
    cat = c; renderCats(); pick(p);
  };
  setLang(lang);

  // ---------- Audio ----------
  // Recording captures raw PCM through the Web Audio graph (no codecs to break on iOS).
  // Playback goes through an <audio> element with a WAV file, so the iPhone silent switch
  // and the "earpiece while mic is open" routing don't mute it.
  let ctx = null, stream = null, srcNode = null, proc = null, chunks = [], current = null, startT = 0, timer = null;
  const clip = { orig: null, origRev: null, mine: null, mineRev: null };
  const urls = {};

  function showErr(msg){ const e = $('err'); e.textContent = msg; e.hidden = false; e.scrollIntoView({behavior:'smooth', block:'center'}); }
  function hideErr(){ $('err').hidden = true; }

  function session(type){ try{ if(navigator.audioSession) navigator.audioSession.type = type; }catch(e){} }

  function audioCtx(){
    if(!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if(ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  const reverse = c => ({ data: c.data.slice().reverse(), sr: c.sr });

  function trim(c){
    const d = c.data, th = 0.02; let s = 0, e = d.length - 1;
    while(s < e && Math.abs(d[s]) < th) s++;
    while(e > s && Math.abs(d[e]) < th) e--;
    const pad = Math.floor(c.sr * 0.08);
    s = Math.max(0, s - pad); e = Math.min(d.length - 1, e + pad);
    if(e - s < c.sr * 0.2) return c;
    return { data: d.slice(s, e + 1), sr: c.sr };
  }

  function normalize(c){
    let m = 0; for(const v of c.data){ const a = Math.abs(v); if(a > m) m = a; }
    if(m < 0.001) return c;
    const g = Math.min(0.9 / m, 8), out = new Float32Array(c.data.length);
    for(let i = 0; i < out.length; i++) out[i] = c.data[i] * g;
    return { data: out, sr: c.sr };
  }

  function wav(clips){
    const sr = clips[0].sr, gap = Math.floor(sr * 0.6);
    const len = clips.reduce((a, c) => a + c.data.length, 0) + gap * (clips.length - 1);
    const ab = new ArrayBuffer(44 + len * 2), v = new DataView(ab);
    const w = (p, s) => { for(let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i)); };
    w(0,'RIFF'); v.setUint32(4, 36 + len * 2, true); w(8,'WAVE'); w(12,'fmt ');
    v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,1,true);
    v.setUint32(24,sr,true); v.setUint32(28,sr*2,true); v.setUint16(32,2,true); v.setUint16(34,16,true);
    w(36,'data'); v.setUint32(40, len * 2, true);
    let o = 44;
    clips.forEach((c, i) => {
      for(const x of c.data){ const s = Math.max(-1, Math.min(1, x)); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
      if(i < clips.length - 1) o += gap * 2;
    });
    return new Blob([ab], { type: 'audio/wav' });
  }

  function urlFor(key, clips){
    if(urls[key]) URL.revokeObjectURL(urls[key]);
    urls[key] = URL.createObjectURL(wav(clips));
    return urls[key];
  }

  function play(key, rate = 1){
    if(!urls[key]) return;
    session('playback');
    player.pause();
    player.src = urls[key];
    player.preservesPitch = player.webkitPreservesPitch = true;
    player.playbackRate = rate;
    player.currentTime = 0;
    const p = player.play();
    if(p && p.catch) p.catch(() => showErr('Звук не запустился. Нажми кнопку воспроизведения ещё раз.'));
  }

  function draw(canvas, c, color){
    const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    const g = canvas.getContext('2d'); g.scale(dpr, dpr); g.clearRect(0, 0, w, h);
    if(!c){ g.fillStyle = '#2e2745'; g.fillRect(0, h/2 - 1, w, 2); return; }
    const d = c.data, bars = Math.max(1, Math.floor(w / 4)), step = Math.max(1, Math.floor(d.length / bars));
    let max = 0.001; const peaks = [];
    for(let i = 0; i < bars; i++){ let m = 0; for(let j = 0; j < step; j++){ const v = Math.abs(d[i*step + j] || 0); if(v > m) m = v; } peaks.push(m); if(m > max) max = m; }
    g.fillStyle = color;
    peaks.forEach((p, i) => { const bh = Math.max(2, (p / max) * (h - 6)); g.fillRect(i * 4, (h - bh) / 2, 2.5, bh); });
  }
  function redraw(){
    draw($('w1'), clip.orig, '#ffd23f'); draw($('w2'), clip.origRev, '#ffd23f');
    draw($('w3'), clip.mine, '#3ddcb1'); draw($('w4'), clip.mineRev, '#3ddcb1');
  }

  async function startRec(which){
    const ac = audioCtx();            // created inside the tap, so iOS allows it
    player.pause(); hideErr();
    if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
      showErr(/Telegram|Instagram|FBAN|FBAV|VK|WhatsApp/i.test(navigator.userAgent)
        ? 'Встроенный браузер мессенджера не даёт доступ к микрофону. Открой ссылку в Safari или Chrome (⋯ → «Открыть в браузере»).'
        : 'Этот браузер не умеет записывать звук. Открой ссылку в Safari или Chrome.');
      return;
    }
    session('play-and-record');
    try{
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    }catch(e){
      session('playback');
      showErr(e && e.name === 'NotAllowedError'
        ? 'Доступ к микрофону запрещён. iPhone: Настройки → Safari → Микрофон → «Разрешить». Android: значок замка у адреса → Разрешения → Микрофон.'
        : 'Не удалось включить микрофон: ' + (e && e.name || 'ошибка') + '. Закрой другие приложения, которые его используют, и попробуй снова.');
      return;
    }
    if(ac.state !== 'running') try{ await ac.resume(); }catch(e){}
    chunks = []; current = which;
    srcNode = ac.createMediaStreamSource(stream);
    proc = ac.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = e => { chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
    const mute = ac.createGain(); mute.gain.value = 0;
    srcNode.connect(proc); proc.connect(mute); mute.connect(ac.destination);

    const btn = $(which === 'orig' ? 'rec1' : 'rec2'), t = $(which === 'orig' ? 't1' : 't2');
    btn.classList.add('on'); btn.textContent = '■ Стоп';
    startT = Date.now();
    timer = setInterval(() => { t.textContent = ((Date.now() - startT) / 1000).toFixed(1) + ' с'; }, 100);
  }

  function stopRec(){
    const which = current; current = null;
    clearInterval(timer);
    ['rec1','rec2'].forEach(id => { $(id).classList.remove('on'); $(id).textContent = '● Перезаписать'; });
    try{ srcNode && srcNode.disconnect(); proc && proc.disconnect(); }catch(e){}
    if(stream) stream.getTracks().forEach(t => t.stop());   // release the mic so iOS goes back to the loud speaker
    stream = srcNode = proc = null;
    session('playback');

    const len = chunks.reduce((a, c) => a + c.length, 0);
    if(len < ctx.sampleRate * 0.3){
      showErr('Запись получилась пустой. Нажми «Запись», скажи фразу и только потом нажми «Стоп».');
      return;
    }
    const data = new Float32Array(len); let o = 0;
    for(const c of chunks){ data.set(c, o); o += c.length; }
    chunks = [];
    const c = normalize(trim({ data, sr: ctx.sampleRate }));
    finish(which, c);
  }

  function finish(which, c){
    if(which === 'orig'){
      clip.orig = c; clip.origRev = reverse(c); clip.mine = clip.mineRev = null;
      urlFor('orig', [clip.orig]); urlFor('origRev', [clip.origRev]);
      $('fwd1').disabled = false; $('fwd2').disabled = true; $('rec2').textContent = '● Запись'; $('t2').textContent = '';
      $('s2').classList.remove('off'); $('s3').classList.remove('off'); $('s4').classList.add('off');
      redraw();
      $('s2').scrollIntoView({behavior:'smooth', block:'center'});
      play('origRev', +$('spd').value);
    }else{
      clip.mine = c; clip.mineRev = reverse(c);
      urlFor('mine', [clip.mine]); urlFor('mineRev', [clip.mineRev]); urlFor('both', [clip.orig, clip.mineRev]);
      $('fwd2').disabled = false;
      $('s4').classList.remove('off');
      redraw();
      $('s4').scrollIntoView({behavior:'smooth', block:'center'});
      play('mineRev');
    }
  }

  function toggle(which){ if(current === which) stopRec(); else if(!current) startRec(which); }

  $('rec1').onclick = () => toggle('orig');
  $('rec2').onclick = () => toggle('mine');
  $('fwd1').onclick = () => play('orig');
  $('rev1').onclick = () => play('origRev', +$('spd').value);
  $('fwd2').onclick = () => play('mine');
  $('rev2').onclick = () => play('mineRev');
  $('both').onclick = () => play('both');
  $('spd').oninput = e => {
    $('spdv').textContent = (+e.target.value).toFixed(2).replace(/\.?0+$/, '') + '×';
    if(player.src === urls.origRev) player.playbackRate = +e.target.value;
  };
  $('share').onclick = async () => {
    if(!clip.orig || !clip.mineRev) return;
    const file = new File([wav([clip.orig, clip.mineRev])], 'naoborot.wav', { type: 'audio/wav' });
    if(navigator.canShare && navigator.canShare({ files: [file] })){
      try{ await navigator.share({ files: [file], title: phrase || 'Скажи наоборот' }); }catch(e){}
    }else{
      const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click();
    }
  };
  $('reset').onclick = () => {
    player.pause(); if(current) stopRec(); hideErr();
    Object.keys(clip).forEach(k => clip[k] = null);
    redraw();
    $('t1').textContent = $('t2').textContent = '';
    $('rec1').textContent = $('rec2').textContent = '● Запись';
    $('fwd1').disabled = $('fwd2').disabled = true;
    ['s2','s3','s4'].forEach(id => $(id).classList.add('off'));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  addEventListener('resize', redraw);
  redraw();
})();
