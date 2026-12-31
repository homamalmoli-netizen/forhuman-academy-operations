// Standort und andere Zusatzdaten werden beim Hochladen auf dem Server entfernt. Nur erfundene Werte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, testJpeg, HALLE } from './helpers.js';

// EXIF mit Ausrichtung 6 und „GPS“-Text dahinter
const exif = Buffer.concat([Buffer.from('Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0', 'latin1'), Buffer.from('GPS-GEHEIM')]);
const pngChunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length); b.write(t, 4, 'latin1'); d.copy(b, 8); return b; };
const png = (...extra) => Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])), ...extra, pngChunk('IDAT', Buffer.from('BILD')), pngChunk('IEND', Buffer.alloc(0))]);
const riff = (t, d) => { const h = Buffer.alloc(8); h.write(t, 0, 'latin1'); h.writeUInt32LE(d.length, 4); return Buffer.concat([h, d, Buffer.alloc(d.length % 2)]); };
const webp = () => riff('RIFF', Buffer.concat([Buffer.from('WEBP'), riff('VP8X', Buffer.from([0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0])), riff('VP8 ', Buffer.from('BILD!')), riff('EXIF', Buffer.from('GPS-GEHEIM')), riff('XMP ', Buffer.from('GPS-GEHEIM'))]));

test('JPEG, PNG und WEBP: Zusatzdaten sind weder gespeichert noch abrufbar, das Bild bleibt', async () => {
  const srv = await startServer();
  try {
    const emp = await srv.client().as('employee_halle');
    const up = (data, type, purpose) => emp.req('POST', `/api/media?branch=${HALLE}&purpose=${purpose}`, undefined, { raw: { data, type } });
    const jpg = Buffer.concat([testJpeg([[0xe1, exif], [0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0GPS-GEHEIM')], [0xed, Buffer.from('Photoshop 3.0\0GPS-GEHEIM')], [0xe2, Buffer.from('MPF\0GPS-GEHEIM')], [0xe2, Buffer.from('ICC_PROFILE\0\x01\x01FARBE')], [0xfe, Buffer.from('GPS-GEHEIM')]]), Buffer.from('GPS-GEHEIM')]);
    for (const purpose of ['evidence', 'problem', 'certificate', 'receipt']) {
      for (const [data, type] of [[jpg, 'image/jpeg'], [png(pngChunk('eXIf', Buffer.from('GPS-GEHEIM')), pngChunk('tEXt', Buffer.from('GPS-GEHEIM'))), 'image/png'], [webp(), 'image/webp']]) {
        const r = await up(data, type, purpose);
        assert.equal(r.status, 200, `${type} ${purpose}`);
        const m = srv.db.prepare('SELECT storage_key, size, mime FROM media WHERE id = ?').get(r.data.id), file = readFileSync(join(srv.uploadDir, m.storage_key));
        assert.equal(file.includes('GPS-GEHEIM'), false, `${type} ${purpose}`);
        assert.equal(m.size, file.length); assert.equal(m.mime, type);
        if (type === 'image/jpeg') {
          assert.ok(file.includes(Buffer.alloc(200, 1)) && file.includes('FARBE')); assert.deepEqual([...file.subarray(-2)], [0xff, 0xd9]);
          assert.ok(file.includes(Buffer.from('\x01\x12\0\x03\0\0\0\x01\0\x06', 'latin1')), 'Ausrichtung bleibt, sonst liegt das Foto quer');
        } else assert.ok(file.includes('BILD'));
        if (type === 'image/webp') { assert.equal(file[20], 0); assert.equal(file.readUInt32LE(4), file.length - 8); }
      }
    }
    // Aufbau nicht lesbar: ablehnen statt mit möglichem Standort speichern
    for (const data of [Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]), exif]), png().subarray(0, 40), webp().subarray(0, 24)]) assert.equal((await up(data, 'image/jpeg', 'evidence')).data.error, 'file_type');
  } finally { await srv.close(); }
});
