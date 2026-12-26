'use strict';
/* Glättet den Bildtakt von iPhone-Aufnahmen – ohne Neukodierung, ohne Qualitätsverlust.
   Safari schreibt ungenaue Zeitstempel: Bildabstände schwanken zwischen 28 und 40 ms, und an
   den Speichergrenzen kommt ein Bild teils nach 2 ms, das nächste steht dann ~65 ms. In Fotos
   sieht man das als Ruckeln. Hier werden die Zeiten geglättet und das fragmentierte MP4 als
   normales MP4 neu verpackt. Bild- und Tondaten bleiben unverändert (nur Blob-Ausschnitte,
   das Video wird nicht in den Arbeitsspeicher geladen).
   Bei allem Unerwarteten wird ein Fehler geworfen; der Aufrufer behält dann das Original. */
const mp4fix = (() => {
  const TS = 90000;               // Zeitbasis der neuen Videospur
  const MAX_SHIFT = 0.045;        // so weit darf ein Bild höchstens wandern (Lippensynchronität)
  const GAP = 0.15;               // längere Pausen sind echte Lücken und bleiben erhalten
  const fail = m => { throw new Error('mp4fix: ' + m); };

  const view = u => new DataView(u.buffer, u.byteOffset, u.byteLength);
  const type = (u, p) => String.fromCharCode(u[p], u[p + 1], u[p + 2], u[p + 3]);
  function boxes(u) {
    const d = view(u), out = [];
    for (let p = 0; p + 8 <= u.length;) {
      let size = d.getUint32(p), h = 8;
      if (size === 1) { size = Number(d.getBigUint64(p + 8)); h = 16; }
      if (size < h || p + size > u.length) fail('Box beschädigt');
      out.push({ type: type(u, p + 4), raw: u.subarray(p, p + size), body: u.subarray(p + h, p + size) });
      p += size;
    }
    return out;
  }
  const kid = (u, t) => (boxes(u).find(b => b.type === t) || fail(t + ' fehlt'));

  const join = parts => {
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
  const u32 = arr => { const out = new Uint8Array(arr.length * 4), d = view(out); arr.forEach((v, i) => d.setUint32(i * 4, v)); return out; };
  const box = (t, ...parts) => {
    const body = join(parts), head = u32([body.length + 8, 0]);
    for (let i = 0; i < 4; i++) head[4 + i] = t.charCodeAt(i);
    return join([head, body]);
  };
  const patch = (raw, edits) => { const c = raw.slice(), d = view(c); for (const [p, v] of edits) d.setUint32(p, v); return c; };

  /* Kopffelder gibt es mit 32 Bit (Version 0) und 64 Bit (Version 1) breiten Zeiten.
     Liefert die Position von Kennung/Zeitbasis; setDur trägt die neue Dauer ein. */
  const idPos = b => b.body[0] ? 20 : 12;
  const setDur = (b, off, dur, more = []) => { // off: Abstand Kennung/Zeitbasis -> Dauer
    const h = b.raw.length - b.body.length, p = h + idPos(b) + off;
    return patch(b.raw, more.concat(b.body[0] ? [[p, 0], [p + 4, dur]] : [[p, dur]]));
  };
  /* Schnittliste nur hinnehmen, wenn sie nichts verschiebt (ein Eintrag ab 0) */
  function plainEdit(edts) {
    const e = kid(edts.body, 'elst'), d = view(e.body);
    if (d.getUint32(4) !== 1) return false;
    return e.body[0] ? d.getBigInt64(16) === 0n : d.getInt32(12) === 0;
  }

  function readTracks(moov) {
    const tracks = new Map();
    for (const b of boxes(moov)) {
      if (b.type !== 'trak') continue;
      const tkhd = kid(b.body, 'tkhd'), mdia = kid(b.body, 'mdia'), mdhd = kid(mdia.body, 'mdhd');
      if (boxes(b.body).some(x => x.type === 'edts' && !plainEdit(x))) fail('Schnittliste');
      const minf = kid(mdia.body, 'minf'), hdlr = kid(mdia.body, 'hdlr');
      tracks.set(view(tkhd.body).getUint32(idPos(tkhd)), {
        video: type(hdlr.body, 8) === 'vide', tkhd, mdhd, hdlr, minf,
        stsd: kid(kid(minf.body, 'stbl').body, 'stsd'),
        scale: view(mdhd.body).getUint32(idPos(mdhd)), times: [], sizes: [], keys: [], chunks: [], end: 0, def: [0, 0, 0],
      });
    }
    for (const b of boxes(kid(moov, 'mvex').body)) {
      if (b.type !== 'trex') continue;
      const d = view(b.body), t = tracks.get(d.getUint32(4));
      if (t) t.def = [d.getUint32(12), d.getUint32(16), d.getUint32(20)];
    }
    return tracks;
  }

  function readMoof(moof, moofPos, tracks) {
    for (const traf of boxes(moof)) {
      if (traf.type !== 'traf') continue;
      let t = null, base = moofPos, dur = 0, size = 0, flags = 0, next = 0;
      for (const b of boxes(traf.body)) {
        const d = view(b.body), f = d.byteLength >= 4 ? d.getUint32(0) & 0xffffff : 0;
        if (b.type === 'tfhd') {
          t = tracks.get(d.getUint32(4)) || fail('Spur unbekannt');
          let p = 8; [dur, size, flags] = t.def;
          if (f & 1) { base = Number(d.getBigUint64(p)); p += 8; }
          if (f & 2) p += 4;
          if (f & 8) { dur = d.getUint32(p); p += 4; }
          if (f & 16) { size = d.getUint32(p); p += 4; }
          if (f & 32) flags = d.getUint32(p);
          next = base;
        } else if (b.type === 'tfdt') {
          t.end = b.body[0] ? Number(d.getBigUint64(4)) : d.getUint32(4);
        } else if (b.type === 'trun') {
          const n = d.getUint32(4); let p = 8, pos = next, first = null;
          if (f & 1) { pos = base + d.getInt32(p); p += 4; }
          if (f & 4) { first = d.getUint32(p); p += 4; }
          const start = pos;
          for (let i = 0; i < n; i++) {
            let sd = dur, ss = size, sf = i === 0 && first !== null ? first : flags;
            if (f & 0x100) { sd = d.getUint32(p); p += 4; }
            if (f & 0x200) { ss = d.getUint32(p); p += 4; }
            if (f & 0x400) { sf = d.getUint32(p); p += 4; }
            if (f & 0x800) { if (d.getInt32(p)) fail('Bildreihenfolge'); p += 4; } // B-Bilder: nicht anfassen
            if (!(sf & 0x10000)) t.keys.push(t.sizes.length + 1);
            t.times.push(t.end); t.sizes.push(ss);
            t.end += sd; pos += ss;
          }
          next = pos;
          if (n) t.chunks.push({ pos: start, len: pos - start, n });
        }
      }
    }
  }

  /* Zeiten (Sekunden) glätten. Zuerst ein exakt gleichmäßiger Takt über die ganze Aufnahme; weicht
     der irgendwo zu weit ab (z. B. Kamera wechselt bei wenig Licht die Bildrate), gleitend glätten. */
  function smooth(times) {
    const out = [];
    for (let a = 0; a < times.length;) {
      let b = a + 1;
      while (b < times.length && times[b] - times[b - 1] < GAP) b++;
      for (const x of smoothPart(times.slice(a, b))) out.push(x);
      a = b;
    }
    // Bilder dürfen nie rückwärts oder fast gleichzeitig laufen (auch nicht an echten Lücken)
    for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i], out[i - 1] + 0.004);
    return out;
  }
  function fitLine(t, a, b) { // Ausgleichsgerade durch t[a..b)
    const n = b - a, mx = (n - 1) / 2; let my = 0, sxy = 0, sxx = 0;
    for (let i = 0; i < n; i++) my += t[a + i] / n;
    for (let i = 0; i < n; i++) { sxy += (i - mx) * (t[a + i] - my); sxx += (i - mx) ** 2; }
    const k = sxx ? sxy / sxx : 0;
    return i => my + (i - a - mx) * k;
  }
  function smoothPart(t) {
    const n = t.length; if (n < 8) return t;
    const all = fitLine(t, 0, n);
    if (t.every((x, i) => Math.abs(x - all(i)) <= MAX_SHIFT)) return t.map((_, i) => all(i));
    return t.map((x, i) => {
      const y = fitLine(t, Math.max(0, i - 15), Math.min(n, i + 16))(i);
      return Math.max(x - MAX_SHIFT, Math.min(x + MAX_SHIFT, y));
    });
  }

  const runs = durs => {
    const r = [];
    for (const d of durs) { const l = r[r.length - 1]; if (l && l[1] === d) l[0]++; else r.push([1, d]); }
    return r;
  };

  async function fix(blob) {
    // Kästen auf oberster Ebene durchgehen; nur Köpfe lesen, nie die Bilddaten
    const read = async (a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer());
    let tracks = null, moov = null, frags = 0;
    for (let p = 0; p + 8 <= blob.size;) {
      const h = await read(p, p + 16), d = view(h), t = type(h, 4);
      let size = d.getUint32(0);
      if (size === 1) size = Number(d.getBigUint64(8));
      if (size === 0) size = blob.size - p;
      if (size < 8) fail('Box beschädigt');
      if (p + size > blob.size) fail('Datei unvollständig');
      if (t === 'moov') { moov = (await read(p, p + size)).subarray(8); tracks = readTracks(moov); }
      else if (t === 'moof') { if (!tracks) fail('moov fehlt'); readMoof((await read(p, p + size)).subarray(8), p, tracks); frags++; }
      p += size;
    }
    if (!frags) fail('nicht fragmentiert');
    const list = [...tracks.values()].filter(t => t.sizes.length);
    const video = list.find(t => t.video);
    if (!video || video.sizes.length < 2) fail('keine Videospur');

    for (const t of list) {
      const n = t.sizes.length;
      let times = t.times, end = t.end;
      if (t.video) {
        const sec = smooth(times.map(x => x / t.scale));
        times = sec.map(x => Math.max(0, Math.round(x * TS)));
        end = Math.round((sec[n - 1] + (sec[n - 1] - sec[0]) / (n - 1)) * TS);
        t.scale = TS;
      }
      // Erstes Bild gilt ab 0, damit Bild und Ton ohne Schnittliste synchron bleiben
      t.durs = times.map((x, i) => (i + 1 < n ? times[i + 1] : end) - (i ? x : 0));
      if (t.durs.some(x => x < 0)) fail('Zeitfolge');
      t.total = end;
    }

    // Reihenfolge der Datenblöcke wie im Original, damit Bild und Ton verschränkt bleiben
    const order = list.flatMap(t => t.chunks.map(c => ({ ...c, t }))).sort((a, b) => a.pos - b.pos);
    const dataLen = order.reduce((s, c) => s + c.len, 0);
    if (dataLen > 0xf0000000) fail('zu groß');
    const mvhd = kid(moov, 'mvhd');
    const mvScale = view(mvhd.body).getUint32(idPos(mvhd));
    const movieDur = t => Math.round(t.total / t.scale * mvScale);

    const build = dataStart => {
      let o = dataStart; list.forEach(t => { t.offs = []; });
      for (const c of order) { c.t.offs.push(o); o += c.len; }
      return box('moov', setDur(mvhd, 4, Math.max(...list.map(movieDur))), ...list.map(t => {
        const st = runs(t.durs), sc = [];
        t.chunks.forEach((c, i) => { if (!i || t.chunks[i - 1].n !== c.n) sc.push(i + 1, c.n, 1); });
        const stbl = box('stbl', t.stsd.raw,
          box('stts', u32([0, st.length].concat(st.flat()))),
          ...(t.video ? [box('stss', u32([0, t.keys.length].concat(t.keys)))] : []),
          box('stsc', u32([0, sc.length / 3].concat(sc))),
          box('stsz', u32([0, 0, t.sizes.length].concat(t.sizes))),
          box('stco', u32([0, t.offs.length].concat(t.offs))));
        return box('trak', setDur(t.tkhd, 8, movieDur(t)),
          box('mdia', setDur(t.mdhd, 4, t.total, [[t.mdhd.raw.length - t.mdhd.body.length + idPos(t.mdhd), t.scale]]), t.hdlr.raw,
            box('minf', ...boxes(t.minf.body).filter(b => b.type !== 'stbl').map(b => b.raw), stbl)));
      }));
    };
    const ftyp = box('ftyp', new TextEncoder().encode('isom\0\0\x02\0isomiso2avc1mp41'));
    const start = ftyp.length + build(0).length + 8;
    const mdat = u32([dataLen + 8, 0x6d646174]);
    return new Blob([ftyp, build(start), mdat, ...order.map(c => blob.slice(c.pos, c.pos + c.len))], { type: blob.type });
  }
  return { fix, smooth };
})();
if (typeof module !== 'undefined') module.exports = mp4fix;
