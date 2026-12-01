"use strict";

function transposeMidiBuffer(arrayBuffer, semitones) {
  const raw = new Uint8Array(arrayBuffer.slice(0));
  if (semitones === 0 || raw.length < 14) return raw;
  const view = new DataView(raw.buffer);
  const hdrLen = view.getUint32(4, false);
  let pos = 8 + hdrLen;
  while (pos + 8 <= raw.length) {
    const isTrk = raw[pos] === 0x4d && raw[pos+1] === 0x54 && raw[pos+2] === 0x72 && raw[pos+3] === 0x6b;
    const clen = view.getUint32(pos + 4, false);
    pos += 8;
    const endPos = Math.min(raw.length, pos + clen);
    if (isTrk) {
      let p = pos, rs = 0;
      while (p < endPos) {
        while (p < endPos) { const b = raw[p++]; if (!(b & 0x80)) break; }
        if (p >= endPos) break;
        let st = raw[p];
        if (st & 0x80) { p++; if (st < 0xf0) rs = st; } else { st = rs; }
        const mt = st & 0xf0, ch = st & 0x0f;
        if (mt === 0x80 || mt === 0x90 || mt === 0xa0) {
          if (ch !== 9 && p < endPos) {
            raw[p] = Math.max(0, Math.min(127, raw[p] + semitones));
          }
          p += 2;
        } else if (mt === 0xb0 || mt === 0xe0) {
          p += 2;
        } else if (mt === 0xc0 || mt === 0xd0) {
          p += 1;
        } else if (st === 0xff) {
          p++;
          let ml = 0;
          while (p < endPos) { const b = raw[p++]; ml = (ml << 7) | (b & 0x7f); if (!(b & 0x80)) break; }
          p += ml;
        } else if (st === 0xf0 || st === 0xf7) {
          let sl = 0;
          while (p < endPos) { const b = raw[p++]; sl = (sl << 7) | (b & 0x7f); if (!(b & 0x80)) break; }
          p += sl;
        }
      }
    }
    pos = endPos;
  }
  return raw;
}

function parseMidiBinary(uint8Data) {
  if (uint8Data.length < 14 || uint8Data[0] !== 0x4d || uint8Data[1] !== 0x54 || uint8Data[2] !== 0x68 || uint8Data[3] !== 0x64) {
    throw new Error("有効なMIDIヘッダが見つかりません。");
  }
  const view = new DataView(uint8Data.buffer, uint8Data.byteOffset, uint8Data.byteLength);
  const hdrLen = view.getUint32(4, false);
  const division = view.getUint16(12, false);
  let pos = 8 + hdrLen;
  const tracks = [];
  while (pos + 8 <= uint8Data.length) {
    const isTrk = uint8Data[pos] === 0x4d && uint8Data[pos+1] === 0x54 && uint8Data[pos+2] === 0x72 && uint8Data[pos+3] === 0x6b;
    const clen = view.getUint32(pos + 4, false);
    pos += 8;
    const endPos = Math.min(uint8Data.length, pos + clen);
    if (isTrk) tracks.push([pos, endPos]);
    pos = endPos;
  }

  let totalNotes = 0;
  for (let t = 0; t < tracks.length; t++) {
    let p = tracks[t][0], endPos = tracks[t][1], rs = 0;
    while (p < endPos) {
      while (p < endPos) { const b = uint8Data[p++]; if (!(b & 0x80)) break; }
      if (p >= endPos) break;
      let st = uint8Data[p];
      if (st & 0x80) { p++; if (st < 0xf0) rs = st; } else { st = rs; }
      const mt = st & 0xf0;
      if (mt === 0x90) { if (uint8Data[p + 1] > 0) totalNotes++; p += 2; }
      else if (mt === 0x80 || mt === 0xa0 || mt === 0xb0 || mt === 0xe0) p += 2;
      else if (mt === 0xc0 || mt === 0xd0) p += 1;
      else if (st === 0xff) {
        p++; let ml = 0;
        while (p < endPos) { const b = uint8Data[p++]; ml = (ml << 7) | (b & 0x7f); if (!(b & 0x80)) break; }
        p += ml;
      } else if (st === 0xf0 || st === 0xf7) {
        let sl = 0;
        while (p < endPos) { const b = uint8Data[p++]; sl = (sl << 7) | (b & 0x7f); if (!(b & 0x80)) break; }
        p += sl;
      }
    }
  }

  const outStartTk = new Float64Array(totalNotes);
  const outEndTk = new Float64Array(totalNotes);
  const outPitch = new Int32Array(totalNotes);
  const outVel = new Uint8Array(totalNotes);
  const outCh = new Uint8Array(totalNotes);
  const outColor = new Uint8Array(totalNotes);
  const tempoList = [{ tick: 0, val: 500000 }];
  const progChanges = [];

  let writeIdx = 0, maxTick = 0;
  const activeTick = new Float64Array(16 * 128);
  const activeIdx = new Int32Array(16 * 128);

  for (let t = 0; t < tracks.length; t++) {
    let p = tracks[t][0], endPos = tracks[t][1], tick = 0, rs = 0;
    activeTick.fill(-1); activeIdx.fill(-1);
    while (p < endPos) {
      let delta = 0;
      while (p < endPos) { const b = uint8Data[p++]; delta = (delta << 7) | (b & 0x7f); if (!(b & 0x80)) break; }
      tick += delta;
      if (p >= endPos) break;
      let st = uint8Data[p];
      if (st & 0x80) { p++; if (st < 0xf0) rs = st; } else { st = rs; }
      const mt = st & 0xf0, ch = st & 0x0f;
      if (mt === 0x90) {
        const note = uint8Data[p], vel = uint8Data[p + 1]; p += 2;
        const key = ch * 128 + note;
        if (vel > 0) {
          if (activeTick[key] === -1 && writeIdx < totalNotes) {
            activeTick[key] = tick; activeIdx[key] = writeIdx;
            outStartTk[writeIdx] = tick; outEndTk[writeIdx] = tick + 1;
            outPitch[writeIdx] = note; outVel[writeIdx] = vel; outCh[writeIdx] = ch;
            outColor[writeIdx] = (t * 16 + ch) & 255;
            writeIdx++;
          }
        } else {
          const idx = activeIdx[key];
          if (idx !== -1) {
            if (tick > activeTick[key]) outEndTk[idx] = tick;
            activeTick[key] = -1; activeIdx[key] = -1;
          }
        }
      } else if (mt === 0x80) {
        const note = uint8Data[p]; p += 2;
        const key = ch * 128 + note, idx = activeIdx[key];
        if (idx !== -1) {
          if (tick > activeTick[key]) outEndTk[idx] = tick;
          activeTick[key] = -1; activeIdx[key] = -1;
        }
      } else if (mt === 0xc0) {
        progChanges.push({ tick, ch, prog: uint8Data[p] }); p += 1;
      } else if (mt === 0xa0 || mt === 0xb0 || mt === 0xe0) {
        p += 2;
      } else if (mt === 0xd0) {
        p += 1;
      } else if (st === 0xff) {
        const metaType = uint8Data[p++];
        let ml = 0;
        while (p < endPos) { const b = uint8Data[p++]; ml = (ml << 7) | (b & 0x7f); if (!(b & 0x80)) break; }
        if (metaType === 0x51 && ml === 3) {
          const tVal = (uint8Data[p] << 16) | (uint8Data[p + 1] << 8) | uint8Data[p + 2];
          tempoList.push({ tick, val: tVal });
        }
        p += ml;
      } else if (st === 0xf0 || st === 0xf7) {
        let sl = 0;
        while (p < endPos) { const b = uint8Data[p++]; sl = (sl << 7) | (b & 0x7f); if (!(b & 0x80)) break; }
        p += sl;
      }
    }
    if (tick > maxTick) maxTick = tick;
  }

  tempoList.sort((a, b) => a.tick - b.tick);
  const tSecs = new Float64Array(tempoList.length);
  for (let i = 1; i < tempoList.length; i++) {
    const dt = tempoList[i].tick - tempoList[i - 1].tick;
    tSecs[i] = tSecs[i - 1] + (dt / division) * (tempoList[i - 1].val / 1000000.0);
  }
  const bpms = new Float64Array(tempoList.length);
  for (let i = 0; i < tempoList.length; i++) bpms[i] = 60000000.0 / Math.max(1, tempoList[i].val);

  function tickToSec(tk) {
    let lo = 0, hi = tempoList.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (tempoList[mid].tick <= tk) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    return tSecs[ans] + ((tk - tempoList[ans].tick) / division) * (tempoList[ans].val / 1000000.0);
  }

  const order = new Int32Array(writeIdx);
  for (let i = 0; i < writeIdx; i++) order[i] = i;
  order.sort((a, b) => outStartTk[a] - outStartTk[b]);

  const starts = new Float64Array(writeIdx);
  const ends = new Float64Array(writeIdx);
  const pitches = new Int32Array(writeIdx);
  const vels = new Uint8Array(writeIdx);
  const chs = new Uint8Array(writeIdx);
  const colors = new Uint8Array(writeIdx);
  let noteEndDur = 0;
  for (let i = 0; i < writeIdx; i++) {
    const oi = order[i];
    starts[i] = tickToSec(outStartTk[oi]);
    ends[i] = tickToSec(outEndTk[oi]);
    if (ends[i] > noteEndDur) noteEndDur = ends[i];
    pitches[i] = outPitch[oi];
    vels[i] = outVel[oi];
    chs[i] = outCh[oi];
    colors[i] = outColor[oi];
  }
  const progEvents = progChanges.map(pc => ({ sec: tickToSec(pc.tick), ch: pc.ch, prog: pc.prog }));
  return { starts, ends, pitches, vels, chs, colors, noteEndDur, tSecs, bpms, progEvents };
}

class SoundFontEngine {
  constructor() {
    this.sf2Samples = null;
    this.presets = new Map();
  }

  loadSF2(arrayBuffer) {
    const u8 = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);
    if (u8.length < 24 || String.fromCharCode(...u8.slice(0, 4)) !== "RIFF" || String.fromCharCode(...u8.slice(8, 12)) !== "sfbk") {
      throw new Error("有効なSoundFont2 (.sf2) ファイルではありません。");
    }

    const chunks = {};
    let pos = 12;
    while (pos + 8 <= u8.length) {
      const id = String.fromCharCode(...u8.slice(pos, pos + 4));
      const sz = view.getUint32(pos + 4, true);
      pos += 8;
      if (id === "LIST") {
        let p = pos + 4, endP = pos + sz;
        while (p + 8 <= endP) {
          const cid = String.fromCharCode(...u8.slice(p, p + 4));
          const csz = view.getUint32(p + 4, true);
          p += 8;
          chunks[cid] = { off: p, len: csz };
          p += csz + (csz & 1);
        }
      }
      pos += sz + (sz & 1);
    }

    if (!chunks.smpl || !chunks.shdr || !chunks.phdr || !chunks.pbag || !chunks.pgen || !chunks.inst || !chunks.ibag || !chunks.igen) {
      throw new Error("SF2の必要なチャンク構造が不足しています。");
    }

    const totalSamples = chunks.smpl.len >> 1;
    const pcm = new Float32Array(totalSamples);
    for (let i = 0; i < totalSamples; i++) {
      pcm[i] = view.getInt16(chunks.smpl.off + i * 2, true) / 32768.0;
    }

    const shdrs = [];
    for (let i = 0; i < Math.floor(chunks.shdr.len / 46); i++) {
      const o = chunks.shdr.off + i * 46;
      shdrs.push({
        st: view.getUint32(o + 20, true),
        en: view.getUint32(o + 24, true),
        lpSt: view.getUint32(o + 28, true),
        lpEn: view.getUint32(o + 32, true),
        sr: view.getUint32(o + 36, true) || 44100,
        root: u8[o + 40],
        tune: view.getInt8(o + 41),
        sType: view.getUint16(o + 44, true)
      });
    }

    const readGens = (genChunk, idx0, idx1) => {
      const list = [];
      for (let g = idx0; g < idx1; g++) {
        const o = genChunk.off + g * 4;
        if (o + 4 > genChunk.off + genChunk.len) break;
        list.push({
          op: view.getUint16(o, true),
          u16: view.getUint16(o + 2, true),
          i16: view.getInt16(o + 2, true),
          lo: u8[o + 2],
          hi: u8[o + 3]
        });
      }
      return list;
    };

    const instList = [];
    const numInst = Math.floor(chunks.inst.len / 22);
    for (let i = 0; i < numInst - 1; i++) {
      const o = chunks.inst.off + i * 22;
      const bag0 = view.getUint16(o + 20, true);
      const bag1 = view.getUint16(o + 42, true);
      const zones = [];
      let globalZone = null;

      for (let b = bag0; b < bag1; b++) {
        const bo = chunks.ibag.off + b * 4;
        const g0 = view.getUint16(bo, true);
        const g1 = view.getUint16(bo + 4, true);
        const gens = readGens(chunks.igen, g0, g1);
        let keyLo = 0, keyHi = 127, velLo = 0, velHi = 127;
        let sampleId = -1, rootOverride = -1, coarseTune = 0, fineTune = 0, sampleMode = 0, volRel = 0.35;

        for (const gn of gens) {
          if (gn.op === 43) { keyLo = gn.lo; keyHi = gn.hi; }
          else if (gn.op === 44) { velLo = gn.lo; velHi = gn.hi; }
          else if (gn.op === 58) { rootOverride = gn.u16; }
          else if (gn.op === 51) { coarseTune = gn.i16; }
          else if (gn.op === 52) { fineTune = gn.i16; }
          else if (gn.op === 54) { sampleMode = gn.u16 & 3; }
          else if (gn.op === 38) { volRel = Math.max(0.05, Math.min(3.0, Math.pow(2, gn.i16 / 1200.0))); }
          else if (gn.op === 53) { sampleId = gn.u16; }
        }

        const zObj = { keyLo, keyHi, velLo, velHi, sampleId, rootOverride, coarseTune, fineTune, sampleMode, volRel };
        if (sampleId === -1 && b === bag0) {
          globalZone = zObj;
        } else if (sampleId >= 0 && sampleId < shdrs.length) {
          const sh = shdrs[sampleId];
          if (sh.en > sh.st + 16 && sh.en <= totalSamples) {
            const root = rootOverride >= 0 && rootOverride <= 127 ? rootOverride : (sh.root <= 127 ? sh.root : 60);
            const tune = (globalZone ? globalZone.coarseTune * 100 + globalZone.fineTune : 0) + coarseTune * 100 + fineTune + sh.tune;
            const mode = sampleMode || (globalZone ? globalZone.sampleMode : 0);
            zones.push({
              keyLo, keyHi, velLo, velHi,
              st: sh.st, en: sh.en, lpSt: sh.lpSt, lpEn: sh.lpEn,
              sr: sh.sr, root, tuneCents: tune, loopMode: mode, volRel
            });
          }
        }
      }
      instList.push(zones);
    }
    const presets = new Map();
    const numPhdr = Math.floor(chunks.phdr.len / 38);
    for (let i = 0; i < numPhdr - 1; i++) {
      const o = chunks.phdr.off + i * 38;
      const presetNum = view.getUint16(o + 20, true);
      const bankNum = view.getUint16(o + 22, true);
      const bag0 = view.getUint16(o + 24, true);
      const bag1 = view.getUint16(o + 62, true);
      const pZones = [];

      for (let b = bag0; b < bag1; b++) {
        const bo = chunks.pbag.off + b * 4;
        const g0 = view.getUint16(bo, true);
        const g1 = view.getUint16(bo + 4, true);
        const gens = readGens(chunks.pgen, g0, g1);
        let keyLo = 0, keyHi = 127, instId = -1, coarse = 0, fine = 0;
        for (const gn of gens) {
          if (gn.op === 43) { keyLo = gn.lo; keyHi = gn.hi; }
          else if (gn.op === 51) { coarse = gn.i16; }
          else if (gn.op === 52) { fine = gn.i16; }
          else if (gn.op === 41) { instId = gn.u16; }
        }
        if (instId >= 0 && instId < instList.length) {
          for (const iz of instList[instId]) {
            pZones.push({
              ...iz,
              keyLo: Math.max(keyLo, iz.keyLo),
              keyHi: Math.min(keyHi, iz.keyHi),
              tuneCents: iz.tuneCents + coarse * 100 + fine
            });
          }
        }
      }
      if (pZones.length > 0) {
        presets.set(`${bankNum}:${presetNum}`, pZones);
        if (!presets.has(`0:${presetNum}`)) presets.set(`0:${presetNum}`, pZones);
      }
    }

    if (presets.size === 0) throw new Error("SF2から有効なプリセットを構築できませんでした。");
    this.sf2Samples = pcm;
    this.presets = presets;
  }

  clearSF2() {
    this.sf2Samples = null;
    this.presets.clear();
  }

  findZone(bank, prog, pitch, vel) {
    let zones = this.presets.get(`${bank}:${prog}`) || this.presets.get(`0:${prog}`) || this.presets.get("0:0");
    if (!zones) zones = this.presets.values().next().value;
    if (!zones || zones.length === 0) return null;

    let best = null, bestDist = 999;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (pitch >= z.keyLo && pitch <= z.keyHi && vel >= z.velLo && vel <= z.velHi) {
        return z;
      }
      const d = pitch < z.keyLo ? (z.keyLo - pitch) : (pitch > z.keyHi ? (pitch - z.keyHi) : 0);
      if (d < bestDist) { bestDist = d; best = z; }
    }
    return best;
  }

  renderOfflineStereo(timeline, totalDuration, sr = 44100) {
    const totalFrames = Math.ceil(totalDuration * sr);
    const left = new Float32Array(totalFrames);
    const right = new Float32Array(totalFrames);
    const { starts, ends, pitches, vels, chs, progEvents } = timeline;
    const count = starts.length;
    const useSf2 = (this.sf2Samples !== null && this.presets.size > 0);

    const chProg = new Uint8Array(16);
    let peIdx = 0;

    for (let i = 0; i < count; i++) {
      const sSec = starts[i];
      while (progEvents && peIdx < progEvents.length && progEvents[peIdx].sec <= sSec) {
        chProg[progEvents[peIdx].ch] = progEvents[peIdx].prog;
        peIdx++;
      }

      const eSec = Math.max(sSec + 0.04, ends[i]);
      const pitch = pitches[i];
      const vel = vels[i];
      const ch = chs[i];
      const isDrum = (ch === 9);
      const gain = (vel / 127.0) * 0.16;
      const pan = ((pitch - 60) / 64.0) * 0.35;
      const lGain = gain * Math.max(0.2, 0.75 - pan);
      const rGain = gain * Math.max(0.2, 0.75 + pan);

      const f0 = Math.max(0, Math.floor(sSec * sr));
      const noteLen = Math.max(1, Math.floor((eSec - sSec) * sr));
      if (useSf2) {
        const bank = isDrum ? 128 : 0;
        const prog = isDrum ? 0 : chProg[ch];
        const z = this.findZone(bank, prog, pitch, vel);
        if (z) {
          const ratio = (z.sr / sr) * Math.pow(2, (pitch - z.root + z.tuneCents / 100.0) / 12.0);
          const hasLoop = (z.loopMode === 1 || z.loopMode === 3) && (z.lpEn > z.lpSt + 16 && z.lpEn <= z.en);
          const loopLen = z.lpEn - z.lpSt;
          const relLen = Math.max(1, Math.floor((isDrum ? 0.5 : z.volRel) * sr));
          const fEnd = Math.min(totalFrames, f0 + (isDrum ? Math.floor(1.5 * sr) : noteLen + relLen));
          let pos = z.st;
          const pcm = this.sf2Samples;

          for (let f = f0; f < fEnd; f++) {
            const dt = f - f0;
            let env = 1.0;
            if (!isDrum) {
              if (dt < 160) env = dt / 160.0;
              else if (dt > noteLen) env = Math.max(0.0, 1.0 - (dt - noteLen) / relLen);
              else if (!hasLoop) env = Math.exp(-(dt - 160) / (sr * 2.5));
            }
            if (env <= 0.0005) break;

            const idx = pos | 0;
            if (idx >= z.en - 1) break;
            const frac = pos - idx;
            const samp = (pcm[idx] * (1.0 - frac) + pcm[idx + 1] * frac) * env;
            left[f] += samp * lGain * 2.1;
            right[f] += samp * rGain * 2.1;

            pos += ratio;
            if (hasLoop && (!isDrum && dt < noteLen) && pos >= z.lpEn) {
              pos = z.lpSt + ((pos - z.lpSt) % loopLen);
            }
          }
          continue;
        }
      }

      if (isDrum) {
        const dLen = Math.min(totalFrames - f0, Math.floor(0.18 * sr));
        let seed = (pitch * 1315423911) | 1;
        for (let k = 0; k < dLen; k++) {
          seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5;
          const env = Math.exp(-k / (sr * 0.035));
          const tone = Math.sin(k * 0.025 * (1.0 - k / (dLen * 1.4))) * 0.6;
          const sig = ((seed / 2147483648.0) * 0.4 + tone) * env * gain * 1.3;
          left[f0 + k] += sig * lGain * 4.0;
          right[f0 + k] += sig * rGain * 4.0;
        }
      } else {
        const relLen = Math.max(1, Math.floor(0.32 * sr));
        const fEnd = Math.min(totalFrames, f0 + noteLen + relLen);
        const freq = 440.0 * Math.pow(2, (pitch - 69) / 12.0);
        const w1 = (2.0 * Math.PI * freq) / sr;
        const w2 = w1 * 2.0, w3 = w1 * 3.0;
        for (let f = f0; f < fEnd; f++) {
          const dt = f - f0;
          let env = 1.0;
          if (dt < 180) env = dt / 180.0;
          else if (dt > noteLen) env = Math.max(0.0, 1.0 - (dt - noteLen) / relLen);
          else env = Math.exp(-(dt - 180) / (sr * 1.4));
          if (env <= 0.0005) break;
          const wave = (Math.sin(w1 * dt) * 0.65 + Math.sin(w2 * dt) * 0.25 * env + Math.sin(w3 * dt) * 0.10 * env * env) * env;
          left[f] += wave * lGain;
          right[f] += wave * rGain;
        }
      }
    }

    for (let i = 0; i < totalFrames; i++) {
      left[i] = Math.tanh(left[i]);
      right[i] = Math.tanh(right[i]);
    }
    return { left, right, sr };
  }
}
function hsvToRgb(h, s, v) {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  let r = 0, g = 0, b = 0;
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    case 5: r = v; g = p; b = q; break;
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

function buildColorPalettes() {
  const whitePal = new Array(256);
  const blackPal = new Array(256);
  const whiteBorder = new Array(256);
  const blackBorder = new Array(256);
  const whiteHead = new Array(256);
  const blackHead = new Array(256);
  const baseHues = [0.55, 0.08, 0.33, 0.88, 0.15, 0.72, 0.45, 0.01, 0.62, 0.25, 0.95, 0.40, 0.12, 0.78, 0.50, 0.30];

  for (let i = 0; i < 256; i++) {
    const ch = i & 15;
    const trk = i >> 4;
    const hue = (baseHues[ch] + trk * 0.137) % 1.0;
    const [rw, gw, bw] = hsvToRgb(hue, 0.85, 1.0);
    const [rb, gb, bb] = hsvToRgb(hue, 0.92, 0.74);
    const [rwb, gwb, bwb] = hsvToRgb(hue, 0.95, 0.38);
    const [rbb, gbb, bbb] = hsvToRgb(hue, 0.98, 0.25);

    whitePal[i] = `rgb(${rw},${gw},${bw})`;
    blackPal[i] = `rgb(${rb},${gb},${bb})`;
    whiteBorder[i] = `rgb(${rwb},${gwb},${bwb})`;
    blackBorder[i] = `rgb(${rbb},${gbb},${bbb})`;
    whiteHead[i] = `rgb(${Math.min(255, rw + 125)},${Math.min(255, gw + 125)},${Math.min(255, bw + 125)})`;
    blackHead[i] = `rgb(${Math.min(255, rb + 125)},${Math.min(255, gb + 125)},${Math.min(255, bb + 125)})`;
  }
  return { whitePal, blackPal, whiteBorder, blackBorder, whiteHead, blackHead };
}

class SpectrumAnalyzer {
  constructor(stereoPcm, fps, totalFrames, numBars = 28) {
    this.numBars = numBars;
    this.levels = new Float32Array(totalFrames * numBars);
    const { left, right, sr } = stereoPcm;
    const len = left.length;
    const winSize = 1024;
    const prev = new Float32Array(numBars);

    for (let f = 0; f < totalFrames; f++) {
      const center = Math.floor((f / fps) * sr);
      const s0 = Math.max(0, center - (winSize >> 1));
      for (let b = 0; b < numBars; b++) {
        const freq = 45.0 * Math.pow(240.0, b / (numBars - 1));
        const w = (2.0 * Math.PI * freq) / sr;
        const coeff = 2.0 * Math.cos(w);
        let q1 = 0, q2 = 0;
        const step = 2;
        const nSamples = Math.min(winSize, len - s0);
        for (let k = 0; k < nSamples; k += step) {
          const idx = s0 + k;
          const x = 0.5 * (left[idx] + right[idx]);
          const q0 = coeff * q1 - q2 + x;
          q2 = q1; q1 = q0;
        }
        const mag = Math.sqrt(Math.max(0, q1 * q1 + q2 * q2 - q1 * q2 * coeff)) / (nSamples / step);
        const val = Math.min(1.0, Math.log1p(mag * 18.0) / 2.6);
        prev[b] = Math.max(val, prev[b] * 0.78);
        this.levels[f * numBars + b] = prev[b];
      }
    }
  }

  draw(ctx, frameIdx, w, yKb, scale) {
    const base = frameIdx * this.numBars;
    if (base >= this.levels.length) return;
    const maxH = Math.round(75 * scale);
    const barW = w / this.numBars;
    const gap = Math.max(2, Math.round(3 * scale));
    ctx.save();
    ctx.globalAlpha = 0.65;
    for (let b = 0; b < this.numBars; b++) {
      const lv = this.levels[base + b];
      const bh = Math.round(lv * maxH);
      if (bh <= 1) continue;
      const x0 = Math.floor(b * barW) + gap;
      const bw = Math.max(1, Math.floor((b + 1) * barW) - gap - x0);
      const hue = Math.round(((0.52 - 0.45 * lv + 1.0) % 1.0) * 360);
      ctx.fillStyle = `hsl(${hue}, 85%, 55%)`;
      ctx.fillRect(x0, yKb - bh, bw, bh);
    }
    ctx.restore();
  }
}

function drawOsdOverlay(ctx, lines, w, yKb, scale, posMode) {
  if (!lines.length) return;
  const fontSize = Math.max(12, Math.round(14 * scale));
  const lineH = Math.round(fontSize * 1.45);
  const pad = Math.round(10 * scale);
  ctx.save();
  ctx.font = `bold ${fontSize}px Consolas, "Courier New", monospace`;
  let maxW = 0;
  for (const s of lines) {
    const mw = ctx.measureText(s).width;
    if (mw > maxW) maxW = mw;
  }
  const boxW = Math.ceil(maxW + pad * 2);
  const boxH = Math.ceil(lines.length * lineH + pad * 1.6);
  const bx = posMode.includes("r") ? (w - pad - boxW) : pad;
  const by = posMode.includes("b") ? Math.max(pad, yKb - pad - boxH) : pad;

  ctx.fillStyle = "rgba(10, 14, 22, 0.62)";
  ctx.beginPath();
  ctx.roundRect(bx, by, boxW, boxH, Math.round(6 * scale));
  ctx.fill();

  ctx.fillStyle = "#f5faff";
  ctx.textBaseline = "top";
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], bx + pad, by + pad * 0.8 + i * lineH);
  }
  ctx.restore();
}

function drawTitleOverlay(ctx, title, credit, w, h, scale, alpha) {
  if (alpha <= 0 || (!title && !credit)) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0, 0, 0, 0.9)";
  ctx.shadowBlur = Math.round(10 * scale);
  ctx.shadowOffsetX = Math.round(3 * scale);
  ctx.shadowOffsetY = Math.round(3 * scale);

  const tSize = Math.max(24, Math.round(46 * scale));
  const cSize = Math.max(16, Math.round(25 * scale));
  if (title) {
    ctx.font = `bold ${tSize}px "Meiryo", "Yu Gothic", sans-serif`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(title, w / 2, credit ? h / 2 - 26 * scale : h / 2);
  }
  if (credit) {
    ctx.font = `bold ${cSize}px "Meiryo", "Yu Gothic", sans-serif`;
    ctx.fillStyle = "#b8e2ff";
    ctx.fillText(credit, w / 2, title ? h / 2 + 32 * scale : h / 2);
  }
  ctx.restore();
}

class PianoRollRenderer {
  constructor() {
    this.pal = buildColorPalettes();
    this.pressedColor = new Int32Array(128);
  }

  resolveNoteRange(mode, pitches) {
    if (mode === "128") return [0, 127];
    if (mode === "auto" && pitches.length > 0) {
      let lo = 127, hi = 0;
      for (let i = 0; i < pitches.length; i++) {
        if (pitches[i] < lo) lo = pitches[i];
        if (pitches[i] > hi) hi = pitches[i];
      }
      const isBlk = n => [1, 3, 6, 8, 10].includes(n % 12);
      while (lo > 0 && isBlk(lo)) lo--;
      while (hi < 127 && isBlk(hi)) hi++;
      if (hi - lo < 24) {
        const mid = (lo + hi) >> 1;
        lo = Math.max(0, mid - 12);
        hi = Math.min(127, mid + 12);
        while (lo > 0 && isBlk(lo)) lo--;
        while (hi < 127 && isBlk(hi)) hi++;
      }
      return [lo, hi];
    }
    return [21, 108];
  }

  buildKeyboardLayout(w, kbHeight, yTop, minNote, maxNote) {
    const isBlkNote = n => [1, 3, 6, 8, 10].includes(n % 12);
    let whiteCount = 0;
    for (let n = minNote; n <= maxNote; n++) if (!isBlkNote(n)) whiteCount++;
    const wWidth = w / Math.max(1, whiteCount);
    const bWidth = wWidth * 0.62;
    const bHeight = kbHeight * 0.62;

    const kx0 = new Int32Array(128);
    const kx1 = new Int32Array(128);
    const ky1 = new Int32Array(128);
    const kblk = new Uint8Array(128);

    let whiteIdx = 0;
    for (let n = minNote; n <= maxNote; n++) {
      if (!isBlkNote(n)) {
        const x0 = Math.round(whiteIdx * wWidth);
        const x1 = Math.max(x0 + 1, Math.round((whiteIdx + 1) * wWidth) - 1);
        kx0[n] = x0; kx1[n] = x1; ky1[n] = yTop + kbHeight; kblk[n] = 0;
        whiteIdx++;
      } else {
        const x0 = Math.round(whiteIdx * wWidth - bWidth / 2);
        const x1 = Math.max(x0 + 1, Math.round(x0 + bWidth));
        kx0[n] = x0; kx1[n] = x1; ky1[n] = Math.round(yTop + bHeight); kblk[n] = 1;
      }
    }
    return { kx0, kx1, ky1, kblk, yTop, kbHeight };
  }

  renderFrame(ctx, state, t, frameIdx, leftIdx, rightIdx, playedIdx, npsIdx) {
    const { W, H, scale, Y_KB, pps, minNote, maxNote, kb, bgImg, bgDim, opts, timeline, spectrum } = state;
    const { starts, ends, pitches, colors, noteCount, songLen, tSecs, bpms, titleEvents } = timeline;

    if (bgImg) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, W, Y_KB);
      ctx.save();
      ctx.globalAlpha = bgDim;
      const ir = bgImg.width / bgImg.height;
      const cr = W / H;
      let dw = W, dh = H, dx = 0, dy = 0;
      if (ir > cr) { dw = H * ir; dx = (W - dw) / 2; }
      else { dh = W / ir; dy = (H - dh) / 2; }
      ctx.drawImage(bgImg, dx, dy, dw, dh);
      ctx.restore();
    } else {
      ctx.fillStyle = "rgb(18, 20, 26)";
      ctx.fillRect(0, 0, W, Y_KB);
      const gridStep = Math.max(20, Math.round(35 * scale));
      ctx.fillStyle = "rgb(28, 32, 42)";
      for (let y = 0; y < Y_KB; y += gridStep) ctx.fillRect(0, y, W, 1);
    }

    if (spectrum) spectrum.draw(ctx, frameIdx, W, Y_KB, scale);

    this.pressedColor.fill(-1);
    let polyphony = 0;
    const { kx0, kx1, ky1, kblk } = kb;
    const { whitePal, blackPal, whiteBorder, blackBorder, whiteHead, blackHead } = this.pal;
    const rad = Math.max(2, Math.round(3 * scale));

    for (let i = leftIdx; i < rightIdx; i++) {
      const e = ends[i];
      if (e < t) continue;
      const s = starts[i];
      const n = pitches[i];
      const isHit = (s <= t);
      if (isHit) {
        polyphony++;
        if (n >= minNote && n <= maxNote) this.pressedColor[n] = colors[i];
      }
      if (n < minNote || n > maxNote) continue;

      const cid = colors[i];
      const yb = Math.min(Y_KB, Math.round(Y_KB - (s - t) * pps));
      const yt = Math.max(0, Math.round(Y_KB - (e - t) * pps));
      const nh = yb - yt;
      if (nh <= 0) continue;

      const nx0 = Math.max(0, kx0[n]);
      const nx1 = Math.min(W, Math.max(nx0 + 1, kx1[n]));
      const nw = nx1 - nx0;
      const isB = kblk[n] === 1;

      ctx.fillStyle = isB ? blackPal[cid] : whitePal[cid];
      ctx.strokeStyle = isB ? blackBorder[cid] : whiteBorder[cid];
      ctx.lineWidth = Math.max(1, Math.round(scale));

      if (nw >= 5 && nh >= 5) {
        ctx.beginPath();
        ctx.roundRect(nx0 + 0.5, yt + 0.5, nw - 1, nh - 1, rad);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillRect(nx0, yt, nw, nh);
      }

      if (isHit && nh >= 3 && nw >= 3) {
        const headH = Math.min(Math.round(6 * scale), Math.max(2, nh >> 2));
        ctx.fillStyle = isB ? blackHead[cid] : whiteHead[cid];
        ctx.fillRect(nx0 + 1, yb - headH, Math.max(1, nw - 2), headH);
      }
    }

    if (opts.useAura) {
      const auraH = Math.max(14, Math.round(65 * scale));
      const y0 = Math.max(0, Y_KB - auraH);
      ctx.save();
      ctx.globalAlpha = 0.55;
      for (let n = minNote; n <= maxNote; n++) {
        const cid = this.pressedColor[n];
        if (cid < 0) continue;
        const x0 = kx0[n], x1 = kx1[n];
        if (x1 <= x0) continue;
        const grad = ctx.createLinearGradient(0, y0, 0, Y_KB);
        grad.addColorStop(0, "rgba(0,0,0,0)");
        grad.addColorStop(1, kblk[n] === 0 ? whitePal[cid] : blackPal[cid]);
        ctx.fillStyle = grad;
        ctx.fillRect(x0, y0, x1 - x0, Y_KB - y0);
      }
      ctx.restore();
    }

    ctx.fillStyle = "rgb(14, 16, 22)";
    ctx.fillRect(0, Y_KB, W, H - Y_KB);
    for (let n = minNote; n <= maxNote; n++) {
      if (kblk[n] === 0) {
        const cid = this.pressedColor[n];
        ctx.fillStyle = cid >= 0 ? whitePal[cid] : "rgb(240, 240, 245)";
        ctx.fillRect(kx0[n], Y_KB, kx1[n] - kx0[n], ky1[n] - Y_KB);
      }
    }
    for (let n = minNote; n <= maxNote; n++) {
      if (kblk[n] === 1) {
        const cid = this.pressedColor[n];
        ctx.fillStyle = cid >= 0 ? blackPal[cid] : "rgb(25, 25, 30)";
        ctx.fillRect(kx0[n], Y_KB, kx1[n] - kx0[n], ky1[n] - Y_KB);
      }
    }

    if (opts.useSeekbar && songLen > 0) {
      const barH = Math.max(3, Math.round(4 * scale));
      const fillW = Math.round(W * Math.min(1.0, Math.max(0.0, t / songLen)));
      ctx.fillStyle = "rgb(35, 40, 52)";
      ctx.fillRect(0, Y_KB - barH, W, barH);
      if (fillW > 0) {
        ctx.fillStyle = "rgb(0, 210, 255)";
        ctx.fillRect(0, Y_KB - barH, fillW, barH);
      }
    }

    for (const ev of titleEvents) {
      if (t >= ev.t0 && t <= ev.t1) {
        const fade = Math.min(1.0, (t - ev.t0) / 0.5, (ev.t1 - t) / 0.5);
        drawTitleOverlay(ctx, ev.title, ev.credit, W, H, scale, Math.max(0, fade));
        break;
      }
    }

    if (opts.anyOsd) {
      const osdLines = [];
      if (opts.osdTime) {
        const cur = Math.floor(Math.min(t, songLen));
        const tot = Math.floor(songLen);
        const fmt = s => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
        osdLines.push(`TIME: ${fmt(cur)} / ${fmt(tot)}`);
      }
      if (opts.osdNotes) osdLines.push(`NOTES: ${playedIdx.toLocaleString()} / ${noteCount.toLocaleString()}`);
      if (opts.osdNps) osdLines.push(`NPS: ${(playedIdx - npsIdx).toLocaleString()}`);
      if (opts.osdPoly) osdLines.push(`POLY: ${polyphony.toLocaleString()}`);
      if (opts.osdBpm) {
        let bi = 0;
        for (let k = 0; k < tSecs.length; k++) { if (tSecs[k] <= t) bi = k; else break; }
        osdLines.push(`BPM: ${bpms[bi].toFixed(1)}`);
      }
      drawOsdOverlay(ctx, osdLines, W, Y_KB, scale, opts.osdPos);
    }
  }
}

class FastMp4Muxer {
  constructor(width, height, fps, sampleRate, channels = 2) {
    this.w = width;
    this.h = height;
    this.fps = fps;
    this.sr = sampleRate;
    this.ch = channels;
    this.vChunks = [];
    this.aChunks = [];
    this.avcC = null;
    this.asc = new Uint8Array([0x12, 0x10]);
  }

  addVideoChunk(chunk, meta) {
    if (meta && meta.decoderConfig && meta.decoderConfig.description && !this.avcC) {
      this.avcC = new Uint8Array(meta.decoderConfig.description);
    }
    const buf = new Uint8Array(chunk.byteLength);
    chunk.copyTo(buf);
    this.vChunks.push({ data: buf, isKey: chunk.type === "key", dur: chunk.duration || Math.round(1000000 / this.fps) });
  }

  addAudioChunk(chunk, meta) {
    if (meta && meta.decoderConfig && meta.decoderConfig.description) {
      this.asc = new Uint8Array(meta.decoderConfig.description);
    }
    const buf = new Uint8Array(chunk.byteLength);
    chunk.copyTo(buf);
    this.aChunks.push({ data: buf, dur: 1024 });
  }

  u32(v) { return new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]); }
  u16(v) { return new Uint8Array([(v >>> 8) & 255, v & 255]); }
  str(s) { return new Uint8Array([...s].map(c => c.charCodeAt(0))); }

  box(type, ...parts) {
    let len = 8;
    for (const p of parts) len += p.length;
    const out = new Uint8Array(len);
    out.set(this.u32(len), 0);
    out.set(this.str(type), 4);
    let off = 8;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }

  fullBox(type, ver, flags, ...parts) {
    const hdr = new Uint8Array([ver, (flags >>> 16) & 255, (flags >>> 8) & 255, flags & 255]);
    return this.box(type, hdr, ...parts);
  }

  build() {
    const ftyp = this.box("ftyp", this.str("isom"), this.u32(512), this.str("isomiso2avc1mp41"));
    let mdatSize = 8;
    for (const v of this.vChunks) mdatSize += v.data.length;
    for (const a of this.aChunks) mdatSize += a.data.length;

    let offset = ftyp.length + 8;
    const vOffsets = new Uint32Array(this.vChunks.length);
    const aOffsets = new Uint32Array(this.aChunks.length);
    for (let i = 0; i < this.vChunks.length; i++) { vOffsets[i] = offset; offset += this.vChunks[i].data.length; }
    for (let i = 0; i < this.aChunks.length; i++) { aOffsets[i] = offset; offset += this.aChunks[i].data.length; }

    const vTimescale = this.fps * 1000;
    const vSampleDur = 1000;
    const vTotalDur = this.vChunks.length * vSampleDur;
    const mvhdDur = Math.round((this.vChunks.length / this.fps) * 1000);

    const matrix = new Uint8Array(36);
    new DataView(matrix.buffer).setUint32(0, 0x00010000);
    new DataView(matrix.buffer).setUint32(16, 0x00010000);
    new DataView(matrix.buffer).setUint32(32, 0x40000000);

    const mvhd = this.fullBox("mvhd", 0, 0,
      this.u32(0), this.u32(0), this.u32(1000), this.u32(mvhdDur),
      this.u32(0x00010000), this.u16(0x0100), new Uint8Array(10), matrix, new Uint8Array(24), this.u32(3)
    );

    const vTkhd = this.fullBox("tkhd", 0, 3,
      this.u32(0), this.u32(0), this.u32(1), this.u32(0), this.u32(mvhdDur),
      new Uint8Array(8), this.u16(0), this.u16(0), this.u16(0), this.u16(0), matrix,
      this.u32(this.w << 16), this.u32(this.h << 16)
    );
    const vMdhd = this.fullBox("mdhd", 0, 0, this.u32(0), this.u32(0), this.u32(vTimescale), this.u32(vTotalDur), this.u16(0x55c4), this.u16(0));
    const vHdlr = this.fullBox("hdlr", 0, 0, this.u32(0), this.str("vide"), new Uint8Array(12), this.str("VideoHandler\0"));
    const vmhd = this.fullBox("vmhd", 0, 1, new Uint8Array(8));
    const dref = this.fullBox("dref", 0, 0, this.u32(1), this.fullBox("url ", 0, 1));
    const dinf = this.box("dinf", dref);

    const avcCBox = this.avcC ? this.box("avcC", this.avcC) : this.box("avcC", new Uint8Array([1, 0x42, 0, 0x1f, 0xff, 0xe1, 0, 0, 0]));
    const avc1 = this.box("avc1",
      new Uint8Array(6), this.u16(1), new Uint8Array(16),
      this.u16(this.w), this.u16(this.h), this.u32(0x00480000), this.u32(0x00480000),
      this.u32(0), this.u16(1), new Uint8Array(32), this.u16(0x0018), this.u16(0xffff), avcCBox
    );
    const vStsd = this.fullBox("stsd", 0, 0, this.u32(1), avc1);
    const vStts = this.fullBox("stts", 0, 0, this.u32(1), this.u32(this.vChunks.length), this.u32(vSampleDur));

    const keyIndices = [];
    for (let i = 0; i < this.vChunks.length; i++) if (this.vChunks[i].isKey) keyIndices.push(i + 1);
    const stssArr = new Uint8Array(keyIndices.length * 4);
    const stssView = new DataView(stssArr.buffer);
    keyIndices.forEach((k, idx) => stssView.setUint32(idx * 4, k));
    const vStss = this.fullBox("stss", 0, 0, this.u32(keyIndices.length), stssArr);

    const vStsc = this.fullBox("stsc", 0, 0, this.u32(1), this.u32(1), this.u32(1), this.u32(1));
    const vStszArr = new Uint8Array(this.vChunks.length * 4);
    const vStszView = new DataView(vStszArr.buffer);
    this.vChunks.forEach((v, idx) => vStszView.setUint32(idx * 4, v.data.length));
    const vStsz = this.fullBox("stsz", 0, 0, this.u32(0), this.u32(this.vChunks.length), vStszArr);

    const vStcoArr = new Uint8Array(vOffsets.length * 4);
    const vStcoView = new DataView(vStcoArr.buffer);
    vOffsets.forEach((o, idx) => vStcoView.setUint32(idx * 4, o));
    const vStco = this.fullBox("stco", 0, 0, this.u32(vOffsets.length), vStcoArr);

    const vStbl = this.box("stbl", vStsd, vStts, vStss, vStsc, vStsz, vStco);
    const vMinf = this.box("minf", vmhd, dinf, vStbl);
    const vMdia = this.box("mdia", vMdhd, vHdlr, vMinf);
    const vTrak = this.box("trak", vTkhd, vMdia);

    const aTotalDur = this.aChunks.length * 1024;
    const aTkhd = this.fullBox("tkhd", 0, 3,
      this.u32(0), this.u32(0), this.u32(2), this.u32(0), this.u32(mvhdDur),
      new Uint8Array(8), this.u16(0), this.u16(0), this.u16(0x0100), this.u16(0), matrix, this.u32(0), this.u32(0)
    );
    const aMdhd = this.fullBox("mdhd", 0, 0, this.u32(0), this.u32(0), this.u32(this.sr), this.u32(aTotalDur), this.u16(0x55c4), this.u16(0));
    const aHdlr = this.fullBox("hdlr", 0, 0, this.u32(0), this.str("soun"), new Uint8Array(12), this.str("SoundHandler\0"));
    const smhd = this.fullBox("smhd", 0, 0, this.u32(0));

    const esdsPayload = new Uint8Array([
      0x03, 23 + this.asc.length, 0x00, 0x02, 0x00,
      0x04, 15 + this.asc.length, 0x40, 0x15, 0, 0, 0, 0, 0x02, 0xee, 0, 0, 0x02, 0xee, 0,
      0x05, this.asc.length, ...this.asc,
      0x06, 0x01, 0x02
    ]);
    const esds = this.fullBox("esds", 0, 0, esdsPayload);
    const mp4a = this.box("mp4a",
      new Uint8Array(6), this.u16(1), new Uint8Array(8),
      this.u16(this.ch), this.u16(16), this.u16(0), this.u16(0), this.u32(this.sr << 16), esds
    );
    const aStsd = this.fullBox("stsd", 0, 0, this.u32(1), mp4a);
    const aStts = this.fullBox("stts", 0, 0, this.u32(1), this.u32(this.aChunks.length), this.u32(1024));
    const aStsc = this.fullBox("stsc", 0, 0, this.u32(1), this.u32(1), this.u32(1), this.u32(1));
    const aStszArr = new Uint8Array(this.aChunks.length * 4);
    const aStszView = new DataView(aStszArr.buffer);
    this.aChunks.forEach((a, idx) => aStszView.setUint32(idx * 4, a.data.length));
    const aStsz = this.fullBox("stsz", 0, 0, this.u32(0), this.u32(this.aChunks.length), aStszArr);

    const aStcoArr = new Uint8Array(aOffsets.length * 4);
    const aStcoView = new DataView(aStcoArr.buffer);
    aOffsets.forEach((o, idx) => aStcoView.setUint32(idx * 4, o));
    const aStco = this.fullBox("stco", 0, 0, this.u32(aOffsets.length), aStcoArr);

    const aStbl = this.box("stbl", aStsd, aStts, aStsc, aStsz, aStco);
    const aMinf = this.box("minf", smhd, dinf, aStbl);
    const aMdia = this.box("mdia", aMdhd, aHdlr, aMinf);
    const aTrak = this.box("trak", aTkhd, aMdia);

    const moov = this.box("moov", mvhd, vTrak, aTrak);
    const mdatHdr = new Uint8Array(8);
    new DataView(mdatHdr.buffer).setUint32(0, mdatSize);
    mdatHdr.set(this.str("mdat"), 4);

    const blobs = [ftyp, mdatHdr];
    for (const v of this.vChunks) blobs.push(v.data);
    for (const a of this.aChunks) blobs.push(a.data);
    blobs.push(moov);
    return new Blob(blobs, { type: "video/mp4" });
  }
}

class WebMidiToMp4Engine {
  constructor(sfEngine, renderer) {
    this.sfEngine = sfEngine;
    this.renderer = renderer;
  }

  buildCombinedTimeline(items, isBatchItem, itemIdx, totalItems, opts) {
    const allNotes = [];
    const allTempo = [];
    const allProgs = [];
    const titleEvents = [];
    let cursor = 0.0;

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const trBuf = transposeMidiBuffer(item.buffer, opts.transpose);
      const parsed = parseMidiBinary(trBuf);
      const songDur = Math.max(0.5, parsed.noteEndDur);

      let lead = 0.0;
      if (items.length > 1) {
        if (opts.batchMode === "title") {
          const preGap = idx > 0 ? 2.0 : 0.0;
          const tStart = cursor + preGap;
          lead = preGap + 5.0;
          titleEvents.push({ t0: tStart, t1: tStart + 3.0, title: item.stem, credit: `Track ${idx + 1} / ${items.length}` });
        } else {
          lead = idx > 0 ? Math.max(0.0, opts.batchGap) : 0.0;
        }
      } else if (isBatchItem) {
        if (opts.batchMode === "title") {
          lead = 5.0;
          titleEvents.push({ t0: 0.0, t1: 3.0, title: item.stem, credit: `Track ${itemIdx + 1} / ${totalItems}` });
        }
      } else if (opts.useTitle && (opts.titleText || opts.creditText)) {
        lead = 5.0;
        titleEvents.push({ t0: 0.0, t1: 3.0, title: opts.titleText, credit: opts.creditText });
      }

      const playStart = cursor + lead;
      for (let i = 0; i < parsed.starts.length; i++) {
        allNotes.push({
          s: parsed.starts[i] + playStart,
          e: parsed.ends[i] + playStart,
          p: parsed.pitches[i],
          v: parsed.vels[i],
          ch: parsed.chs[i],
          c: parsed.colors[i]
        });
      }
      for (let i = 0; i < parsed.tSecs.length; i++) {
        allTempo.push({ t: parsed.tSecs[i] + playStart, bpm: parsed.bpms[i] });
      }
      for (const pc of parsed.progEvents) {
        allProgs.push({ sec: pc.sec + playStart, ch: pc.ch, prog: pc.prog });
      }
      cursor = playStart + songDur;
    }

    allNotes.sort((a, b) => a.s - b.s);
    allTempo.sort((a, b) => a.t - b.t);
    allProgs.sort((a, b) => a.sec - b.sec);
    if (allTempo.length === 0) allTempo.push({ t: 0, bpm: 120.0 });

    const n = allNotes.length;
    const starts = new Float64Array(n);
    const ends = new Float64Array(n);
    const pitches = new Int32Array(n);
    const vels = new Uint8Array(n);
    const chs = new Uint8Array(n);
    const colors = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      starts[i] = allNotes[i].s;
      ends[i] = allNotes[i].e;
      pitches[i] = allNotes[i].p;
      vels[i] = allNotes[i].v;
      chs[i] = allNotes[i].ch;
      colors[i] = allNotes[i].c;
    }

    const tSecs = new Float64Array(allTempo.length);
    const bpms = new Float64Array(allTempo.length);
    for (let i = 0; i < allTempo.length; i++) {
      tSecs[i] = allTempo[i].t;
      bpms[i] = allTempo[i].bpm;
    }

    return {
      starts, ends, pitches, vels, chs, colors,
      noteCount: n, songLen: cursor, totalDuration: cursor + 2.0,
      tSecs, bpms, titleEvents, progEvents: allProgs
    };
  }

  async encodeMp4(timeline, opts, onProgress) {
    if (typeof VideoEncoder === "undefined" || typeof AudioEncoder === "undefined") {
      throw new Error("お使いのブラウザはWebCodecs APIに非対応です。最新のChromeまたはEdgeをご利用ください。");
    }
    const { W, H, FPS } = opts;
    const scale = H / 540.0;
    const KB_H = Math.round(85 * scale);
    const Y_KB = H - KB_H;
    const pps = 220.0 * scale * opts.speed;
    const lookahead = Y_KB / pps;

    const [minNote, maxNote] = this.renderer.resolveNoteRange(opts.keyRange, timeline.pitches);
    const kb = this.renderer.buildKeyboardLayout(W, KB_H, Y_KB, minNote, maxNote);
    const totalFrames = Math.ceil(timeline.totalDuration * FPS);

    onProgress(10, "オフライン音声シンセ合成中...");
    await new Promise(r => setTimeout(r, 10));
    const stereoPcm = this.sfEngine.renderOfflineStereo(timeline, timeline.totalDuration, 44100);

    let spectrum = null;
    if (opts.useSpectrum) {
      onProgress(20, "リアルタイム音量スペクトラム解析中...");
      await new Promise(r => setTimeout(r, 10));
      spectrum = new SpectrumAnalyzer(stereoPcm, FPS, totalFrames, 28);
    }

    const muxer = new FastMp4Muxer(W, H, FPS, 44100, 2);
    const vEncoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: e => { throw e; }
    });
    vEncoder.configure({
      codec: "avc1.42E028",
      width: W,
      height: H,
      bitrate: W >= 1920 ? 8_000_000 : 4_500_000,
      framerate: FPS,
      hardwareAcceleration: "prefer-hardware"
    });

    const aEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: e => { throw e; }
    });
    aEncoder.configure({
      codec: "mp4a.40.2",
      sampleRate: 44100,
      numberOfChannels: 2,
      bitrate: 192000
    });

    const chunkSize = 1024;
    const totalAudioSamples = stereoPcm.left.length;
    for (let pos = 0; pos < totalAudioSamples; pos += chunkSize) {
      const len = Math.min(chunkSize, totalAudioSamples - pos);
      const planar = new Float32Array(chunkSize * 2);
      planar.set(stereoPcm.left.subarray(pos, pos + len), 0);
      planar.set(stereoPcm.right.subarray(pos, pos + len), chunkSize);
      const audioData = new AudioData({
        format: "f32-planar",
        sampleRate: 44100,
        numberOfFrames: chunkSize,
        numberOfChannels: 2,
        timestamp: Math.round((pos / 44100) * 1_000_000),
        data: planar
      });
      aEncoder.encode(audioData);
      audioData.close();
    }
    await aEncoder.flush();
    aEncoder.close();

    const offCanvas = document.createElement("canvas");
    offCanvas.width = W;
    offCanvas.height = H;
    const ctx = offCanvas.getContext("2d", { alpha: false });

    const renderState = {
      W, H, scale, Y_KB, pps, minNote, maxNote, kb,
      bgImg: opts.bgImg, bgDim: opts.bgDim, opts, timeline, spectrum
    };

    let leftIdx = 0, rightIdx = 0, playedIdx = 0, npsIdx = 0;
    const noteCount = timeline.noteCount;
    const frameDurUs = Math.round(1_000_000 / FPS);

    for (let frame = 0; frame < totalFrames; frame++) {
      const t = frame / FPS;
      while (rightIdx < noteCount && timeline.starts[rightIdx] <= t + lookahead) rightIdx++;
      while (leftIdx < rightIdx && timeline.ends[leftIdx] < t) leftIdx++;
      while (playedIdx < noteCount && timeline.starts[playedIdx] <= t) playedIdx++;
      while (npsIdx < playedIdx && timeline.starts[npsIdx] < t - 1.0) npsIdx++;

      this.renderer.renderFrame(ctx, renderState, t, frame, leftIdx, rightIdx, playedIdx, npsIdx);

      const vf = new VideoFrame(offCanvas, { timestamp: frame * frameDurUs, duration: frameDurUs });
      vEncoder.encode(vf, { keyFrame: (frame % (FPS * 2) === 0) });
      vf.close();

      if (frame % Math.max(1, FPS >> 1) === 0) {
        if (vEncoder.encodeQueueSize > 16) await vEncoder.flush();
        const pct = 25 + Math.round((frame / totalFrames) * 73);
        onProgress(pct, `GPU高速エンコード中... ${pct}% (${W}x{H} ${FPS}fps)`);
        await new Promise(r => setTimeout(r, 0));
      }
    }

    onProgress(99, "MP4コンテナを構築中...");
    await vEncoder.flush();
    vEncoder.close();
    return muxer.build();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const $ = id => document.getElementById(id);
  const sfEngine = new SoundFontEngine();
  const renderer = new PianoRollRenderer();
  const engine = new WebMidiToMp4Engine(sfEngine, renderer);

  let singleMidi = null;
  const batchItems = [];
  let bgImage = null;
  let previewAnimId = null;
  let previewAudioCtx = null;
  let previewAudioSrc = null;

  function setStatus(pct, msg) {
    $("progBar").style.width = `${pct}%`;
    $("statusText").textContent = msg;
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function refreshBatchSelect(selIdx = -1) {
    const sel = $("batchList");
    sel.innerHTML = "";
    batchItems.forEach((it, idx) => {
      const opt = document.createElement("option");
      opt.value = idx;
      opt.textContent = `${idx + 1}. ${it.name}`;
      sel.appendChild(opt);
    });
    if (selIdx >= 0 && selIdx < batchItems.length) sel.selectedIndex = selIdx;
  }

  async function handleIncomingFiles(fileList) {
    const files = Array.from(fileList);
    const mids = files.filter(f => /\.(mid|midi)$/i.test(f.name));
    const sf2s = files.filter(f => /\.sf2$/i.test(f.name));
    const imgs = files.filter(f => f.type.startsWith("image/"));

    if (sf2s.length > 0) {
      try {
        const buf = await sf2s[0].arrayBuffer();
        sfEngine.loadSF2(buf);
        $("sf2Name").value = `カスタムSF2: ${sf2s[0].name}`;
        setStatus(0, `SoundFontを読み込みました: ${sf2s[0].name}`);
      } catch (e) {
        alert(e.message);
      }
    }

    if (imgs.length > 0) {
      const img = new Image();
      img.onload = () => {
        bgImage = img;
        $("bgName").value = imgs[0].name;
        setStatus(0, `背景画像をセットしました: ${imgs[0].name}`);
      };
      img.src = URL.createObjectURL(imgs[0]);
    }

    if (mids.length === 1 && batchItems.length === 0) {
      const buf = await mids[0].arrayBuffer();
      const stem = mids[0].name.replace(/\.(mid|midi)$/i, "");
      singleMidi = { name: mids[0].name, stem, buffer: buf };
      $("singleMidiName").value = mids[0].name;
      if (!$("titleText").value.trim()) $("titleText").value = stem;
      setStatus(0, `MIDIをセットしました: ${mids[0].name}`);
    } else if (mids.length >= 1) {
      for (const m of mids) {
        const buf = await m.arrayBuffer();
        batchItems.push({ name: m.name, stem: m.name.replace(/\.(mid|midi)$/i, ""), buffer: buf });
      }
      refreshBatchSelect(batchItems.length - 1);
      setStatus(0, `バッチキューに ${mids.length} 曲追加しました`);
    }
  }

  $("btnSelectMidi").onclick = () => $("fileSingleMidi").click();
  $("fileSingleMidi").onchange = e => handleIncomingFiles(e.target.files);
  $("btnAddBatch").onclick = () => $("fileBatchMidi").click();
  $("fileBatchMidi").onchange = async e => {
    for (const m of Array.from(e.target.files)) {
      const buf = await m.arrayBuffer();
      batchItems.push({ name: m.name, stem: m.name.replace(/\.(mid|midi)$/i, ""), buffer: buf });
    }
    refreshBatchSelect(batchItems.length - 1);
    e.target.value = "";
  };

  $("btnUpBatch").onclick = () => {
    const i = $("batchList").selectedIndex;
    if (i <= 0) return;
    [batchItems[i - 1], batchItems[i]] = [batchItems[i], batchItems[i - 1]];
    refreshBatchSelect(i - 1);
  };
  $("btnDownBatch").onclick = () => {
    const i = $("batchList").selectedIndex;
    if (i < 0 || i >= batchItems.length - 1) return;
    [batchItems[i + 1], batchItems[i]] = [batchItems[i], batchItems[i + 1]];
    refreshBatchSelect(i + 1);
  };
  $("btnDelBatch").onclick = () => {
    const i = $("batchList").selectedIndex;
    if (i < 0) return;
    batchItems.splice(i, 1);
    refreshBatchSelect(Math.min(i, batchItems.length - 1));
  };
  $("btnClearBatch").onclick = () => { batchItems.length = 0; refreshBatchSelect(); };

  $("btnSelectSf2").onclick = () => $("fileSf2").click();
  $("fileSf2").onchange = e => handleIncomingFiles(e.target.files);
  $("btnResetSf2").onclick = () => {
    sfEngine.clearSF2();
    $("sf2Name").value = "内蔵グランドピアノ音源（.sf2ドロップで変更可）";
  };

  $("btnSelectBg").onclick = () => $("fileBg").click();
  $("fileBg").onchange = e => handleIncomingFiles(e.target.files);
  $("btnClearBg").onclick = () => { bgImage = null; $("bgName").value = ""; };

  $("bgDim").oninput = e => $("lblDim").textContent = `${Math.round(parseFloat(e.target.value) * 100)}%`;
  $("noteSpeed").oninput = e => $("lblSpeed").textContent = `${parseFloat(e.target.value).toFixed(1)}x`;
  $("transpose").oninput = e => {
    const v = parseInt(e.target.value, 10);
    $("lblTranspose").textContent = v === 0 ? "0 半音 (原曲キー)" : `${v > 0 ? "+" : ""}${v} 半音`;
  };
  $("btnResetTranspose").onclick = () => { $("transpose").value = 0; $("lblTranspose").textContent = "0 半音 (原曲キー)"; };

  window.addEventListener("dragover", e => { e.preventDefault(); $("dropOverlay").classList.add("active"); });
  window.addEventListener("dragleave", e => { if (e.relatedTarget === null) $("dropOverlay").classList.remove("active"); });
  window.addEventListener("drop", e => {
    e.preventDefault();
    $("dropOverlay").classList.remove("active");
    if (e.dataTransfer && e.dataTransfer.files.length > 0) handleIncomingFiles(e.dataTransfer.files);
  });

  function collectOptions() {
    const [W, H] = $("resolution").value.split("x").map(Number);
    const osdTime = $("osdTime").checked, osdNotes = $("osdNotes").checked, osdNps = $("osdNps").checked, osdPoly = $("osdPoly").checked, osdBpm = $("osdBpm").checked;
    return {
      W, H,
      FPS: parseInt($("fps").value, 10),
      keyRange: $("keyRange").value,
      speed: parseFloat($("noteSpeed").value),
      transpose: parseInt($("transpose").value, 10),
      bgImg: bgImage,
      bgDim: parseFloat($("bgDim").value),
      batchOutType: $("batchOutType").value,
      batchMode: $("batchMode").value,
      batchGap: parseFloat($("batchGap").value) || 0,
      useTitle: $("useTitle").checked,
      titleText: $("titleText").value.trim(),
      creditText: $("creditText").value.trim(),
      useAura: $("useAura").checked,
      useSeekbar: $("useSeekbar").checked,
      useSpectrum: $("useSpectrum").checked,
      osdPos: $("osdPos").value,
      osdTime, osdNotes, osdNps, osdPoly, osdBpm,
      anyOsd: osdTime || osdNotes || osdNps || osdPoly || osdBpm
    };
  }

  function stopPreview() {
    if (previewAnimId) { cancelAnimationFrame(previewAnimId); previewAnimId = null; }
    if (previewAudioSrc) { try { previewAudioSrc.stop(); } catch (_) {} previewAudioSrc = null; }
    if (previewAudioCtx) { try { previewAudioCtx.close(); } catch (_) {} previewAudioCtx = null; }
  }
  $("btnStopPreview").onclick = () => { stopPreview(); setStatus(0, "プレビューを停止しました"); };

  $("btnPreview").onclick = async () => {
    if (batchItems.length === 0 && !singleMidi) { alert("MIDIファイルを選択またはドロップしてください。"); return; }
    stopPreview();
    const opts = collectOptions();
    const items = batchItems.length > 0 ? batchItems : [singleMidi];
    setStatus(20, "プレビュー用の音声とタイムラインを構築中...");
    await new Promise(r => setTimeout(r, 20));

    const timeline = engine.buildCombinedTimeline(items, false, 0, 1, opts);
    const pcm = sfEngine.renderOfflineStereo(timeline, timeline.totalDuration, 44100);
    const totalFrames = Math.ceil(timeline.totalDuration * 60);
    const spectrum = opts.useSpectrum ? new SpectrumAnalyzer(pcm, 60, totalFrames, 28) : null;

    const canvas = $("previewCanvas");
    canvas.width = 960; canvas.height = 540;
    const ctx = canvas.getContext("2d", { alpha: false });
    const scale = 1.0, KB_H = 85, Y_KB = 455, pps = 220.0 * opts.speed, lookahead = Y_KB / pps;
    const [minNote, maxNote] = renderer.resolveNoteRange(opts.keyRange, timeline.pitches);
    const kb = renderer.buildKeyboardLayout(960, KB_H, Y_KB, minNote, maxNote);
    const rState = { W: 960, H: 540, scale, Y_KB, pps, minNote, maxNote, kb, bgImg: opts.bgImg, bgDim: opts.bgDim, opts, timeline, spectrum };

    previewAudioCtx = new AudioContext({ sampleRate: 44100 });
    const abuf = previewAudioCtx.createBuffer(2, pcm.left.length, 44100);
    abuf.copyToChannel(pcm.left, 0);
    abuf.copyToChannel(pcm.right, 1);
    previewAudioSrc = previewAudioCtx.createBufferSource();
    previewAudioSrc.buffer = abuf;
    previewAudioSrc.connect(previewAudioCtx.destination);
    const startAt = previewAudioCtx.currentTime + 0.05;
    previewAudioSrc.start(startAt);
    setStatus(100, "リアルタイムプレビュー再生中...");

    let leftIdx = 0, rightIdx = 0, playedIdx = 0, npsIdx = 0;
    const loop = () => {
      const t = Math.max(0, previewAudioCtx.currentTime - startAt);
      if (t > timeline.totalDuration) { stopPreview(); setStatus(0, "プレビュー再生が完了しました"); return; }
      while (rightIdx < timeline.noteCount && timeline.starts[rightIdx] <= t + lookahead) rightIdx++;
      while (leftIdx < rightIdx && timeline.ends[leftIdx] < t) leftIdx++;
      while (playedIdx < timeline.noteCount && timeline.starts[playedIdx] <= t) playedIdx++;
      while (npsIdx < playedIdx && timeline.starts[npsIdx] < t - 1.0) npsIdx++;
      renderer.renderFrame(ctx, rState, t, Math.floor(t * 60), leftIdx, rightIdx, playedIdx, npsIdx);
      previewAnimId = requestAnimationFrame(loop);
    };
    previewAnimId = requestAnimationFrame(loop);
  };

  $("btnRun").onclick = async () => {
    if (batchItems.length === 0 && !singleMidi) { alert("MIDIファイルを選択またはドロップしてください。"); return; }
    stopPreview();
    $("btnRun").disabled = true;
    try {
      const opts = collectOptions();
      const isBatch = batchItems.length > 0;
      const isIndividual = isBatch && opts.batchOutType === "individual";

      if (isIndividual) {
        for (let i = 0; i < batchItems.length; i++) {
          const item = batchItems[i];
          setStatus(5, `[${i + 1}/${batchItems.length}] ${item.name} を変換中...`);
          const tl = engine.buildCombinedTimeline([item], true, i, batchItems.length, opts);
          const blob = await engine.encodeMp4(tl, opts, (pct, msg) => setStatus(pct, `[${i + 1}/${batchItems.length}] ${msg}`));
          const prefix = String(i + 1).padStart(2, "0");
          downloadBlob(blob, `${prefix}_${item.stem}.mp4`);
        }
        setStatus(100, `全 ${batchItems.length} 曲の連番MP4ダウンロードが完了しました！`);
      } else {
        const items = isBatch ? batchItems : [singleMidi];
        const tl = engine.buildCombinedTimeline(items, false, 0, 1, opts);
        const blob = await engine.encodeMp4(tl, opts, setStatus);
        const outName = isBatch ? "batch_output.mp4" : `${singleMidi.stem}.mp4`;
        downloadBlob(blob, outName);
        setStatus(100, `完了しました！ (${tl.noteCount.toLocaleString()} ノーツ)`);
      }
    } catch (e) {
      setStatus(0, `エラー: ${e.message}`);
      alert(`エラーが発生しました:\n${e.message}`);
    } finally {
      $("btnRun").disabled = false;
    }
  };
});
