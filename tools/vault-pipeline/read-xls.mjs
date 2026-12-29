/**
 * Lector puro en Node.js (cero dependencias externas) para archivos Excel BIFF8 (.xls / OLE2 CFBF).
 * Extrae las hojas como arrays de filas (objetos usando la primera fila como cabeceras o matrices crudas).
 */

import fs from 'node:fs';

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;

function readCfbfStream(buf, streamNameCandidates) {
  if (buf.length < 512) throw new Error('Archivo demasiado pequeño para OLE2 CFBF');
  const sig = buf.subarray(0, 8).toString('hex');
  if (sig !== 'd0cf11e0a1b11ae1') {
    throw new Error(`Firma OLE2 inválida: ${sig}`);
  }

  const sectorShift = buf.readUInt16LE(30);
  const miniSectorShift = buf.readUInt16LE(32);
  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  const firstDirSector = buf.readUInt32LE(48);
  const miniCutoff = buf.readUInt32LE(56);
  const firstMiniFatSector = buf.readUInt32LE(60);
  const numMiniFatSectors = buf.readUInt32LE(64);
  const firstDifatSector = buf.readUInt32LE(68);
  const numDifatSectors = buf.readUInt32LE(72);

  const sectorOffset = (sec) => (sec + 1) * sectorSize;

  // 1. Recolectar sectores FAT desde DIFAT (109 entradas en cabecera + cadena DIFAT)
  const fatSectors = [];
  for (let i = 0; i < 109; i++) {
    const s = buf.readUInt32LE(76 + i * 4);
    if (s !== FREESECT && s !== ENDOFCHAIN) fatSectors.push(s);
  }
  let difatSec = firstDifatSector;
  for (let d = 0; d < numDifatSectors && difatSec !== ENDOFCHAIN && difatSec !== FREESECT; d++) {
    const off = sectorOffset(difatSec);
    const entries = sectorSize / 4 - 1;
    for (let i = 0; i < entries; i++) {
      const s = buf.readUInt32LE(off + i * 4);
      if (s !== FREESECT && s !== ENDOFCHAIN) fatSectors.push(s);
    }
    difatSec = buf.readUInt32LE(off + entries * 4);
  }

  // 2. Construir tabla FAT completa
  const fat = [];
  for (const fsSec of fatSectors) {
    const off = sectorOffset(fsSec);
    for (let i = 0; i < sectorSize; i += 4) {
      fat.push(buf.readUInt32LE(off + i));
    }
  }

  function readChain(startSec, maxSize = Infinity) {
    const chunks = [];
    let cur = startSec;
    let total = 0;
    const seen = new Set();
    while (cur !== ENDOFCHAIN && cur !== FREESECT && cur !== FATSECT && cur !== DIFSECT && cur < fat.length) {
      if (seen.has(cur)) break;
      seen.add(cur);
      const off = sectorOffset(cur);
      const end = Math.min(buf.length, off + sectorSize);
      chunks.push(buf.subarray(off, end));
      total += end - off;
      if (total >= maxSize) break;
      cur = fat[cur];
    }
    const joined = Buffer.concat(chunks);
    return Number.isFinite(maxSize) ? joined.subarray(0, maxSize) : joined;
  }

  // 3. Leer directorio
  const dirBuf = readChain(firstDirSector);
  const entries = [];
  for (let off = 0; off + 128 <= dirBuf.length; off += 128) {
    const nameLen = dirBuf.readUInt16LE(off + 64);
    const type = dirBuf.readUInt8(off + 66);
    if (type === 0 || nameLen < 2) continue;
    const name = dirBuf.subarray(off, off + Math.min(64, nameLen - 2)).toString('utf16le');
    const startSec = dirBuf.readUInt32LE(off + 116);
    const size = dirBuf.readUInt32LE(off + 120);
    entries.push({ name, type, startSec, size });
  }

  const root = entries.find((e) => e.type === 5);
  const target = entries.find((e) =>
    streamNameCandidates.some((c) => e.name.toLowerCase() === c.toLowerCase()),
  );
  if (!target) {
    throw new Error(`Stream no encontrado (${streamNameCandidates.join(', ')}). Disponibles: ${entries.map((e) => e.name).join(', ')}`);
  }

  if (target.size >= miniCutoff || !root) {
    return readChain(target.startSec, target.size);
  }

  // Mini-stream fallback
  const miniStream = readChain(root.startSec, root.size);
  const miniFatBuf = numMiniFatSectors > 0 ? readChain(firstMiniFatSector) : Buffer.alloc(0);
  const miniFat = [];
  for (let i = 0; i + 4 <= miniFatBuf.length; i += 4) miniFat.push(miniFatBuf.readUInt32LE(i));
  const chunks = [];
  let cur = target.startSec;
  let total = 0;
  const seen = new Set();
  while (cur !== ENDOFCHAIN && cur !== FREESECT && cur < miniFat.length && total < target.size) {
    if (seen.has(cur)) break;
    seen.add(cur);
    const off = cur * miniSectorSize;
    chunks.push(miniStream.subarray(off, off + miniSectorSize));
    total += miniSectorSize;
    cur = miniFat[cur];
  }
  return Buffer.concat(chunks).subarray(0, target.size);
}

function decodeRkNumber(rk) {
  const isDiv100 = (rk & 1) !== 0;
  const isInt = (rk & 2) !== 0;
  let val;
  if (isInt) {
    val = rk >> 2;
  } else {
    const tmp = Buffer.alloc(8);
    tmp.writeUInt32LE(0, 0);
    tmp.writeUInt32LE(rk & 0xfffffffc, 4);
    val = tmp.readDoubleLE(0);
  }
  return isDiv100 ? val / 100 : val;
}

/**
 * Lee cadenas Unicode BIFF8 a través de límites de registros CONTINUE (0x003C).
 */
function parseSstRecords(sstRecords) {
  const segs = sstRecords.map((r) => r.data);
  let segIdx = 0;
  let segOff = 8; // saltar cstTotal (4) y cstUnique (4)
  const uniqueCount = segs[0].readUInt32LE(4);

  function ensureBytes(n) {
    while (segIdx < segs.length && segOff >= segs[segIdx].length) {
      segIdx++;
      segOff = 0;
    }
    return segIdx < segs.length && segOff + n <= segs[segIdx].length;
  }

  function readUInt8() {
    ensureBytes(1);
    return segs[segIdx][segOff++];
  }

  function readUInt16LE() {
    ensureBytes(2);
    const v = segs[segIdx].readUInt16LE(segOff);
    segOff += 2;
    return v;
  }

  function readUInt32LE() {
    ensureBytes(4);
    const v = segs[segIdx].readUInt32LE(segOff);
    segOff += 4;
    return v;
  }

  function skipBytes(n) {
    let rem = n;
    while (rem > 0 && segIdx < segs.length) {
      const avail = segs[segIdx].length - segOff;
      if (avail <= 0) {
        segIdx++;
        segOff = 0;
        continue;
      }
      const take = Math.min(avail, rem);
      segOff += take;
      rem -= take;
    }
  }

  const strings = [];
  for (let s = 0; s < uniqueCount && segIdx < segs.length; s++) {
    if (!ensureBytes(3)) break;
    const charCount = readUInt16LE();
    let flags = readUInt8();
    let isUtf16 = (flags & 0x01) !== 0;
    const hasExt = (flags & 0x04) !== 0;
    const hasRich = (flags & 0x08) !== 0;
    const richRuns = hasRich ? readUInt16LE() : 0;
    const extBytes = hasExt ? readUInt32LE() : 0;

    let str = '';
    let charsLeft = charCount;
    while (charsLeft > 0 && segIdx < segs.length) {
      if (segOff >= segs[segIdx].length) {
        // Entrar al siguiente registro CONTINUE: el primer byte indica la codificación de la continuación
        segIdx++;
        segOff = 0;
        if (segIdx >= segs.length) break;
        const contFlag = segs[segIdx][segOff++];
        isUtf16 = (contFlag & 0x01) !== 0;
      }
      const availBytes = segs[segIdx].length - segOff;
      const bytesPerChar = isUtf16 ? 2 : 1;
      const takeChars = Math.min(charsLeft, Math.floor(availBytes / bytesPerChar));
      if (takeChars <= 0) break;
      const slice = segs[segIdx].subarray(segOff, segOff + takeChars * bytesPerChar);
      str += isUtf16 ? slice.toString('utf16le') : slice.toString('latin1');
      segOff += takeChars * bytesPerChar;
      charsLeft -= takeChars;
    }

    if (richRuns > 0) skipBytes(richRuns * 4);
    if (extBytes > 0) skipBytes(extBytes);
    strings.push(str);
  }
  return strings;
}

function readBiffShortString(buf, off) {
  const len = buf[off];
  const flags = buf[off + 1];
  const isUtf16 = (flags & 0x01) !== 0;
  const start = off + 2;
  return isUtf16
    ? buf.subarray(start, start + len * 2).toString('utf16le')
    : buf.subarray(start, start + len).toString('latin1');
}

function readBiffLongString(buf, off) {
  const len = buf.readUInt16LE(off);
  const flags = buf[off + 2];
  const isUtf16 = (flags & 0x01) !== 0;
  const start = off + 3;
  return isUtf16
    ? buf.subarray(start, start + len * 2).toString('utf16le')
    : buf.subarray(start, start + len).toString('latin1');
}

export function readXlsWorkbook(filePath) {
  const raw = fs.readFileSync(filePath);
  const wb = readCfbfStream(raw, ['Workbook', 'Book']);

  // Parsear registros globales del Workbook
  const sheets = [];
  let sst = [];
  let pos = 0;

  while (pos + 4 <= wb.length) {
    const id = wb.readUInt16LE(pos);
    const len = wb.readUInt16LE(pos + 2);
    const data = wb.subarray(pos + 4, pos + 4 + len);
    pos += 4 + len;

    if (id === 0x0085) {
      // BOUNDSHEET
      const bofOffset = data.readUInt32LE(0);
      const name = readBiffShortString(data, 6);
      sheets.push({ name, bofOffset, rows: [] });
    } else if (id === 0x00fc) {
      // SST + registros CONTINUE (0x003C) inmediatamente posteriores
      const sstRecs = [{ id, data }];
      while (pos + 4 <= wb.length && wb.readUInt16LE(pos) === 0x003c) {
        const clen = wb.readUInt16LE(pos + 2);
        const cdata = wb.subarray(pos + 4, pos + 4 + clen);
        sstRecs.push({ id: 0x003c, data: cdata });
        pos += 4 + clen;
      }
      sst = parseSstRecords(sstRecs);
    } else if (id === 0x000a) {
      // EOF del bloque global
      break;
    }
  }

  // Parsear cada hoja desde su BOF
  for (const sheet of sheets) {
    const cellRows = new Map();
    let p = sheet.bofOffset;
    let maxRow = -1;
    let maxCol = -1;

    const setCell = (r, c, val) => {
      let row = cellRows.get(r);
      if (!row) {
        row = [];
        cellRows.set(r, row);
      }
      row[c] = val;
      if (r > maxRow) maxRow = r;
      if (c > maxCol) maxCol = c;
    };

    while (p + 4 <= wb.length) {
      const id = wb.readUInt16LE(p);
      const len = wb.readUInt16LE(p + 2);
      const data = wb.subarray(p + 4, p + 4 + len);
      p += 4 + len;

      if (id === 0x000a) break; // EOF de la hoja
      if (id === 0x00fd && data.length >= 10) {
        // LABELSST
        const r = data.readUInt16LE(0);
        const c = data.readUInt16LE(2);
        const sstIdx = data.readUInt32LE(6);
        setCell(r, c, sst[sstIdx] ?? '');
      } else if (id === 0x0204 && data.length >= 9) {
        // LABEL
        const r = data.readUInt16LE(0);
        const c = data.readUInt16LE(2);
        setCell(r, c, readBiffLongString(data, 6));
      } else if (id === 0x0203 && data.length >= 14) {
        // NUMBER
        const r = data.readUInt16LE(0);
        const c = data.readUInt16LE(2);
        setCell(r, c, data.readDoubleLE(6));
      } else if (id === 0x027e && data.length >= 10) {
        // RK
        const r = data.readUInt16LE(0);
        const c = data.readUInt16LE(2);
        setCell(r, c, decodeRkNumber(data.readUInt32LE(6)));
      } else if (id === 0x00bd && data.length >= 6) {
        // MULRK
        const r = data.readUInt16LE(0);
        const firstCol = data.readUInt16LE(2);
        const lastCol = data.readUInt16LE(data.length - 2);
        for (let c = firstCol; c <= lastCol; c++) {
          const off = 4 + (c - firstCol) * 6;
          if (off + 6 <= data.length - 2) {
            setCell(r, c, decodeRkNumber(data.readUInt32LE(off + 2)));
          }
        }
      } else if (id === 0x0205 && data.length >= 8) {
        // BOOLERR
        const r = data.readUInt16LE(0);
        const c = data.readUInt16LE(2);
        const isErr = data[7] !== 0;
        setCell(r, c, isErr ? null : data[6] !== 0);
      } else if (id === 0x0006 && data.length >= 14) {
        // FORMULA (valor numérico en bytes 6..13 si no es string especial)
        const r = data.readUInt16LE(0);
        const c = data.readUInt16LE(2);
        const tag = data.readUInt16LE(12);
        if (tag !== 0xffff) {
          setCell(r, c, data.readDoubleLE(6));
        }
      }
    }

    const matrix = [];
    for (let r = 0; r <= maxRow; r++) {
      const row = cellRows.get(r) ?? [];
      const dense = new Array(maxCol + 1).fill('');
      for (let c = 0; c <= maxCol; c++) {
        if (row[c] !== undefined && row[c] !== null) dense[c] = row[c];
      }
      matrix.push(dense);
    }

    const headers = (matrix[0] ?? []).map((h) => String(h).trim());
    const objects = [];
    for (let r = 1; r < matrix.length; r++) {
      const obj = { __rowNumber: r + 1 };
      for (let c = 0; c < headers.length; c++) {
        if (headers[c]) obj[headers[c]] = matrix[r][c] ?? '';
      }
      objects.push(obj);
    }
    sheet.headers = headers;
    sheet.rows = objects;
  }

  return { sheets, sstCount: sst.length };
}
