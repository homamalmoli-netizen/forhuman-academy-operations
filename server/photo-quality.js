// Local, deterministic photo quality checks. No external service or contamination classifier.
// Only accept bounded, non-interlaced, 8-bit RGB/RGBA PNG produced by the camera canvas.
// Decode actual pixels rather than trusting MIME or EXIF; strip metadata when storing.
import {inflateSync, deflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const SIG=Buffer.from([137,80,78,71,13,10,26,10]);
function crc32(buf){let c=-1;for(const b of buf){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^-1)>>>0;}
function chunk(type,data){const t=Buffer.from(type);const b=Buffer.alloc(data.length+12);b.writeUInt32BE(data.length);t.copy(b,4);data.copy(b,8);b.writeUInt32BE(crc32(b.subarray(4,8+data.length)),8+data.length);return b;}
function paeth(a,b,c){const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;}
export function inspectPhoto(buf){
 if(buf.length>5*1024*1024||!buf.subarray(0,8).equals(SIG))throw Error('photo_format');
 let w,h,bpp,header=false,end=false,parts=0;const idat=[];
 for(let i=8;i+12<=buf.length;){
  if(++parts>MAX_PARTS)throw Error('photo_format');
  const n=buf.readUInt32BE(i),stop=i+12+n;if(stop>buf.length)throw Error('photo_format');
  const type=buf.toString('ascii',i+4,i+8),d=buf.subarray(i+8,i+8+n);
  if(crc32(buf.subarray(i+4,i+8+n))!==buf.readUInt32BE(i+8+n))throw Error('photo_format');
  if(type==='IHDR'){if(header||i!==8||n!==13)throw Error('photo_format');header=true;w=d.readUInt32BE(0);h=d.readUInt32BE(4);bpp=d[9]===2?3:d[9]===6?4:0;
   if(w<320||h<240||w>1280||h>1280||!bpp||d[8]!==8||d[10]||d[11]||d[12])throw Error('photo_format');}
  else if(type==='IDAT'){if(!header)throw Error('photo_format');idat.push(d);}
  else if(type==='IEND'){if(n||stop!==buf.length)throw Error('photo_format');end=true;break;}
  else if(type[0]===type[0].toUpperCase())throw Error('photo_format');
  i=stop;
 }
 if(!header||!end||!idat.length)throw Error('photo_format');
 const stride=w*bpp,raw=inflateSync(Buffer.concat(idat),{maxOutputLength:(stride+1)*h});
 if(raw.length!==(stride+1)*h)throw Error('photo_format');
 const rgb=Buffer.alloc(w*h*3),prev=Buffer.alloc(stride),row=Buffer.alloc(stride);
 let sum=0,sq=0,edge=0,edges=0;const lum=new Float32Array(w*h);
 for(let y=0;y<h;y++){const off=y*(stride+1),f=raw[off];if(f>4)throw Error('photo_format');
  for(let x=0;x<stride;x++){const a=x>=bpp?row[x-bpp]:0,b=prev[x],c=x>=bpp?prev[x-bpp]:0;row[x]=(raw[off+x+1]+[0,a,b,(a+b)>>1,paeth(a,b,c)][f])&255;}
  for(let x=0;x<w;x++){const i=y*w+x,j=x*bpp;if(bpp===4&&row[j+3]!==255)throw Error('photo_format');
   const r=row[j],g=row[j+1],b=row[j+2];rgb.set([r,g,b],i*3);const l=.2126*r+.7152*g+.0722*b;lum[i]=l;sum+=l;sq+=l*l;
   if(x){edge+=Math.abs(l-lum[i-1]);edges++;}if(y){edge+=Math.abs(l-lum[i-w]);edges++;}
  }row.copy(prev);
 }
 const mean=sum/lum.length,contrast=Math.sqrt(Math.max(0,sq/lum.length-mean*mean)),detail=edge/edges;
 if(mean<25||mean>240||contrast<5||detail<.7)throw Error('photo_quality');
 // Re-encode without ancillary chunks (including EXIF, text, GPS), canonical pixel hash for duplicates.
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=2;
 const clean=Buffer.alloc((w*3+1)*h);for(let y=0;y<h;y++)rgb.copy(clean,y*(w*3+1)+1,y*w*3,(y+1)*w*3);
 return {bytes:Buffer.concat([SIG,chunk('IHDR',ihdr),chunk('IDAT',deflateSync(clean)),chunk('IEND',Buffer.alloc(0))]),digest:createHash('sha256').update(ihdr).update(rgb).digest('hex'),quality:{width:w,height:h,brightness:Math.round(mean),detail:Math.round(detail*10)/10}};
}

// --- Zusatzdaten entfernen (normale Fotos und Nachweise) ---------------------------------------
// inspectPhoto oben nimmt nur die Kamerabilder der Pflichtfotos an (PNG, feste Größe, Helligkeit) und würde normale Handyfotos ablehnen.
// Hier bleibt das Bild unverändert; behalten wird nur, was zur Darstellung nötig ist. Unlesbarer Aufbau → Fehler, nie ungeprüft speichern.
const broken = () => Error('photo_format');
// Echte Fotos haben höchstens einige tausend Blöcke; Millionen kleinster Blöcke würden den Server aufhalten
const MAX_PARTS = 10_000;
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs']);
function stripPng(buf) {
  const out = [SIG];
  for (let i = 8, n = 0, first = true; ; first = false) {
    if (++n > MAX_PARTS || i + 12 > buf.length) throw broken();
    const stop = i + 12 + buf.readUInt32BE(i), type = buf.toString('latin1', i + 4, i + 8);
    if (stop > buf.length || (first && type !== 'IHDR')) throw broken();
    if (PNG_KEEP.has(type)) out.push(buf.subarray(i, stop));
    if (type === 'IEND') return Buffer.concat(out);
    i = stop;
  }
}
// Einzige Angabe, die aus EXIF bleibt: die Ausrichtung (1–8), sonst lägen Handyfotos quer
function orientation(seg) {
  const t = seg.subarray(6), le = t.toString('latin1', 0, 2) === 'II';
  try {
    const u16 = (o) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o)), ifd = le ? t.readUInt32LE(4) : t.readUInt32BE(4);
    for (let n = u16(ifd), o = ifd + 2; n > 0; n--, o += 12) if (u16(o) === 0x0112) { const v = u16(o + 8); return v >= 1 && v <= 8 ? v : 1; }
  } catch { /* unlesbar: ohne Ausrichtung */ }
  return 1;
}
function stripJpeg(buf) {
  const out = []; let turn = 0, scan = false, i = 2, n = 0;
  const starts = (d, s) => d.toString('latin1', 0, s.length) === s;
  for (;;) {
    if (++n > MAX_PARTS) throw broken();
    while (buf[i] === 0) i++; // manche Kameras füllen zwischen den Segmenten mit Nullbytes auf
    if (i >= buf.length && scan) break; // abgebrochene Übertragung nach den Bilddaten: Ende wird ergänzt
    if (buf[i] !== 0xff) throw broken();
    while (buf[i] === 0xff) i++;
    const m = buf[i++];
    if (m === 0xd9) break; // alles nach dem Bildende (z. B. zweites Bild mit eigenem EXIF) entfällt
    if (m === 0x01) continue; // TEM: Marker ohne Inhalt
    if (m === undefined || m < 0xc0 || (m >= 0xd0 && m <= 0xd8) || i + 2 > buf.length) throw broken();
    const stop = i + buf.readUInt16BE(i); if (stop < i + 2 || stop > buf.length) throw broken();
    const d = buf.subarray(i + 2, stop), seg = [Buffer.from([0xff, m]), buf.subarray(i, stop)];
    if (m === 0xe1 && !turn && starts(d, 'Exif\0\0')) turn = orientation(d);
    const app = m >= 0xe0 && m <= 0xef;
    if (app ? (m === 0xe0 && starts(d, 'JFIF\0')) || (m === 0xe2 && starts(d, 'ICC_PROFILE\0')) || (m === 0xee && starts(d, 'Adobe')) : m < 0xf0) out.push(...seg);
    i = stop;
    if (m === 0xda) { // Bilddaten bis zum nächsten echten Marker
      scan = true;
      while (i < buf.length && !(buf[i] === 0xff && i + 1 < buf.length && buf[i + 1] !== 0 && !(buf[i + 1] >= 0xd0 && buf[i + 1] <= 0xd7))) i++;
      out.push(buf.subarray(stop, i));
    }
  }
  if (!scan) throw broken();
  const exif = Buffer.from('Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0' + String.fromCharCode(turn) + '\0\0\0\0\0\0', 'latin1');
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...(turn > 1 ? [Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif] : []), ...out, Buffer.from([0xff, 0xd9])]);
}
const WEBP_KEEP = new Set(['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
function stripWebp(buf) {
  const out = [Buffer.from('WEBP')], end = 8 + buf.readUInt32LE(4); let image = false;
  if (end > buf.length) throw broken();
  for (let i = 12, parts = 0; i < end;) {
    if (++parts > MAX_PARTS || i + 8 > end) throw broken();
    const type = buf.toString('latin1', i, i + 4), n = buf.readUInt32LE(i + 4), stop = i + 8 + n + (n % 2);
    if (i + 8 + n > end) throw broken();
    if (WEBP_KEEP.has(type)) {
      const c = Buffer.alloc(8 + n + (n % 2)); buf.copy(c, 0, i, i + 8 + n);
      if (type === 'VP8X') c[8] &= ~0x0c; else if (type !== 'ICCP') image = true; // Kennzeichen für EXIF und XMP löschen
      out.push(c);
    }
    i = stop;
  }
  if (!image) throw broken();
  const body = Buffer.concat(out), head = Buffer.alloc(8); head.write('RIFF'); head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}
export function stripMetadata(buf, mime) {
  if (mime === 'image/jpeg') return stripJpeg(buf);
  if (mime === 'image/png') return stripPng(buf);
  if (mime === 'image/webp') return stripWebp(buf);
  throw broken();
}
