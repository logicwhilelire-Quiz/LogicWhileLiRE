import { extractFileFromZipBuffer } from './docxQuestionParser';

interface ExtractedDrawingImage {
  row1Based: number;
  rowOff: number;
  colOff: number;
  mime: string;
  data: Buffer;
  widthPx: number;
  heightPx: number;
}

function resolveZipRelativePath(baseDir: string, relativeTarget: string): string {
  const cleanTarget = relativeTarget.trim().replace(/\\/g, '/');
  if (cleanTarget.startsWith('/')) {
    return cleanTarget.replace(/^\/+/, '');
  }
  const parts = baseDir ? baseDir.split('/').filter(Boolean) : [];
  for (const seg of cleanTarget.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

function parseRelsMap(relsXml: string, sourceDir: string): Array<{ id: string; type: string; targetPath: string }> {
  const out: Array<{ id: string; type: string; targetPath: string }> = [];
  const relRegex = /<Relationship\b([^>]+?)\/?\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = relRegex.exec(relsXml)) !== null) {
    const attrs = m[1];
    const idMatch = attrs.match(/\bId="([^"]+)"/i);
    const typeMatch = attrs.match(/\bType="([^"]+)"/i);
    const targetMatch = attrs.match(/\bTarget="([^"]+)"/i);
    if (!idMatch || !targetMatch) continue;
    out.push({
      id: idMatch[1],
      type: typeMatch?.[1] || '',
      targetPath: resolveZipRelativePath(sourceDir, targetMatch[1]),
    });
  }
  return out;
}

function detectImageMime(entryPath: string, data: Buffer): string {
  const lower = entryPath.toLowerCase();
  if (lower.endsWith('.png') || (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50)) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8)) return 'image/jpeg';
  if (lower.endsWith('.gif') || data.subarray(0, 3).toString('ascii') === 'GIF') return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  return 'image/png';
}

function readImageDimensions(data: Buffer, mime: string, emuW?: number, emuH?: number): { widthPx: number; heightPx: number } {
  try {
    if (mime === 'image/png' && data.length >= 24 && data.subarray(1, 4).toString('ascii') === 'PNG') {
      const w = data.readUInt32BE(16);
      const h = data.readUInt32BE(20);
      if (w > 0 && h > 0) return { widthPx: w, heightPx: h };
    }
    if (mime === 'image/gif' && data.length >= 10) {
      const w = data.readUInt16LE(6);
      const h = data.readUInt16LE(8);
      if (w > 0 && h > 0) return { widthPx: w, heightPx: h };
    }
    if (mime === 'image/jpeg' && data.length > 4) {
      let i = 2;
      while (i + 9 < data.length) {
        if (data[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = data[i + 1];
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          const h = data.readUInt16BE(i + 5);
          const w = data.readUInt16BE(i + 7);
          if (w > 0 && h > 0) return { widthPx: w, heightPx: h };
          break;
        }
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        const segLen = data.readUInt16BE(i + 2);
        if (segLen < 2) break;
        i += 2 + segLen;
      }
    }
  } catch {
    // Fall back to EMU / safe dimensions below
  }
  const fallbackW = emuW && emuW > 0 ? Math.max(40, Math.round(emuW / 9525)) : 400;
  const fallbackH = emuH && emuH > 0 ? Math.max(40, Math.round(emuH / 9525)) : 200;
  return { widthPx: fallbackW, heightPx: fallbackH };
}

function buildCombinedRowDiagramDataUri(images: ExtractedDrawingImage[]): string {
  const sorted = [...images].sort((a, b) => (a.rowOff - b.rowOff) || (a.colOff - b.colOff));
  if (sorted.length === 1) {
    const img = sorted[0];
    return `data:${img.mime};base64,${img.data.toString('base64')}`;
  }

  const gap = 14;
  const pad = 10;
  const maxWidth = Math.max(...sorted.map((img) => img.widthPx), 200);
  const totalWidth = maxWidth + pad * 2;
  const totalHeight = sorted.reduce((acc, img) => acc + img.heightPx, 0) + gap * (sorted.length - 1) + pad * 2;

  let yCursor = pad;
  const imageTags = sorted
    .map((img) => {
      const b64 = img.data.toString('base64');
      const tag = `<image x="${pad}" y="${yCursor}" width="${img.widthPx}" height="${img.heightPx}" href="data:${img.mime};base64,${b64}" preserveAspectRatio="xMidYMid meet"/>`;
      yCursor += img.heightPx + gap;
      return tag;
    })
    .join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${totalHeight}" viewBox="0 0 ${totalWidth} ${totalHeight}"><rect width="${totalWidth}" height="${totalHeight}" fill="#ffffff" rx="6"/>${imageTags}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

/**
 * Combines one or more `data:image/...;base64,...` URIs vertically into one crisp SVG data URI
 * (or returns the single URI directly when length === 1).
 */
export function combineDataUrlsToDiagramUri(dataUrls: string[]): string {
  if (!Array.isArray(dataUrls) || dataUrls.length === 0) return '';
  if (dataUrls.length === 1) return dataUrls[0];
  const parsed: ExtractedDrawingImage[] = [];
  for (const url of dataUrls) {
    const m = url.match(/^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=]+)$/i);
    if (!m) continue;
    const data = Buffer.from(m[2], 'base64');
    const dims = readImageDimensions(data, m[1].toLowerCase(), undefined, undefined);
    parsed.push({
      row1Based: 1,
      rowOff: parsed.length,
      colOff: 0,
      mime: m[1].toLowerCase(),
      data,
      widthPx: dims.widthPx,
      heightPx: dims.heightPx,
    });
  }
  if (parsed.length === 0) return dataUrls[0];
  return buildCombinedRowDiagramDataUri(parsed);
}

/**
 * Extracts embedded worksheet images (oneCellAnchor / twoCellAnchor) from an `.xlsx` buffer
 * and returns a Map keyed by 1-based Excel row number (`row + 1`).
 * When multiple images are anchored on the same row, they are cleanly stacked vertically in an SVG data URI.
 */
export function extractXlsxImagesByRow(buffer: Buffer, preferredSheetName = 'Questions'): Map<number, string> {
  const rowImageMap = new Map<number, string>();
  if (!buffer || buffer.length < 4 || buffer.subarray(0, 4).toString('hex') !== '504b0304') {
    return rowImageMap;
  }

  const workbookBuf = extractFileFromZipBuffer(buffer, 'xl/workbook.xml');
  const workbookRelsBuf = extractFileFromZipBuffer(buffer, 'xl/_rels/workbook.xml.rels');
  if (!workbookBuf || !workbookRelsBuf) return rowImageMap;

  const workbookXml = workbookBuf.toString('utf8');
  const sheetEntries: Array<{ name: string; rId: string }> = [];
  const sheetRegex = /<sheet\b([^>]+?)\/?\s*>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = sheetRegex.exec(workbookXml)) !== null) {
    const attrs = sm[1];
    const nameMatch = attrs.match(/\bname="([^"]+)"/i);
    const ridMatch = attrs.match(/\br:id="([^"]+)"/i);
    if (nameMatch && ridMatch) {
      sheetEntries.push({ name: nameMatch[1], rId: ridMatch[1] });
    }
  }
  if (sheetEntries.length === 0) return rowImageMap;

  const targetSheet = sheetEntries.find((s) => s.name === preferredSheetName) || sheetEntries[0];
  const wbRels = parseRelsMap(workbookRelsBuf.toString('utf8'), 'xl');
  const sheetRel = wbRels.find((r) => r.id === targetSheet.rId);
  if (!sheetRel) return rowImageMap;

  const sheetPath = sheetRel.targetPath; // e.g. xl/worksheets/sheet1.xml
  const lastSlash = sheetPath.lastIndexOf('/');
  const sheetDir = lastSlash >= 0 ? sheetPath.slice(0, lastSlash) : '';
  const sheetFile = lastSlash >= 0 ? sheetPath.slice(lastSlash + 1) : sheetPath;
  const sheetRelsPath = sheetDir ? `${sheetDir}/_rels/${sheetFile}.rels` : `_rels/${sheetFile}.rels`;

  const sheetRelsBuf = extractFileFromZipBuffer(buffer, sheetRelsPath);
  if (!sheetRelsBuf) return rowImageMap;

  const drawingRels = parseRelsMap(sheetRelsBuf.toString('utf8'), sheetDir)
    .filter((r) => r.type.toLowerCase().endsWith('/drawing') || r.targetPath.includes('/drawings/'));
  if (drawingRels.length === 0) return rowImageMap;

  const groupedByRow = new Map<number, ExtractedDrawingImage[]>();

  for (const dr of drawingRels) {
    const drawingBuf = extractFileFromZipBuffer(buffer, dr.targetPath);
    if (!drawingBuf) continue;

    const dSlash = dr.targetPath.lastIndexOf('/');
    const dDir = dSlash >= 0 ? dr.targetPath.slice(0, dSlash) : '';
    const dFile = dSlash >= 0 ? dr.targetPath.slice(dSlash + 1) : dr.targetPath;
    const dRelsPath = dDir ? `${dDir}/_rels/${dFile}.rels` : `_rels/${dFile}.rels`;
    const dRelsBuf = extractFileFromZipBuffer(buffer, dRelsPath);
    if (!dRelsBuf) continue;

    const mediaRelMap = new Map<string, string>();
    for (const rel of parseRelsMap(dRelsBuf.toString('utf8'), dDir)) {
      mediaRelMap.set(rel.id, rel.targetPath);
    }

    const drawingXml = drawingBuf.toString('utf8');
    const anchorRegex = /<xdr:(?:oneCellAnchor|twoCellAnchor)\b[^>]*>([\s\S]*?)<\/xdr:(?:oneCellAnchor|twoCellAnchor)>/gi;
    let am: RegExpExecArray | null;
    while ((am = anchorRegex.exec(drawingXml)) !== null) {
      const anchorBody = am[1];
      const fromMatch = anchorBody.match(/<xdr:from\b[^>]*>([\s\S]*?)<\/xdr:from>/i);
      const blipMatch = anchorBody.match(/<a:blip\b[^>]*\br:embed="([^"]+)"/i);
      if (!fromMatch || !blipMatch) continue;

      const rowMatch = fromMatch[1].match(/<xdr:row>\s*(\d+)\s*<\/xdr:row>/i);
      if (!rowMatch) continue;
      const row0 = Number(rowMatch[1]);
      if (!Number.isFinite(row0) || row0 < 0) continue;

      const mediaPath = mediaRelMap.get(blipMatch[1]);
      if (!mediaPath) continue;
      const mediaBuf = extractFileFromZipBuffer(buffer, mediaPath);
      if (!mediaBuf || mediaBuf.length === 0) continue;

      const rowOffMatch = fromMatch[1].match(/<xdr:rowOff>\s*(-?\d+)\s*<\/xdr:rowOff>/i);
      const colOffMatch = fromMatch[1].match(/<xdr:colOff>\s*(-?\d+)\s*<\/xdr:colOff>/i);
      const extMatch = anchorBody.match(/<xdr:ext\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/i);

      const mime = detectImageMime(mediaPath, mediaBuf);
      const dims = readImageDimensions(
        mediaBuf,
        mime,
        extMatch ? Number(extMatch[1]) : undefined,
        extMatch ? Number(extMatch[2]) : undefined
      );

      const row1Based = row0 + 1;
      const list = groupedByRow.get(row1Based) || [];
      list.push({
        row1Based,
        rowOff: rowOffMatch ? Number(rowOffMatch[1]) : 0,
        colOff: colOffMatch ? Number(colOffMatch[1]) : 0,
        mime,
        data: mediaBuf,
        widthPx: dims.widthPx,
        heightPx: dims.heightPx,
      });
      groupedByRow.set(row1Based, list);
    }
  }

  for (const [rowNum, imgs] of groupedByRow.entries()) {
    if (imgs.length > 0) {
      rowImageMap.set(rowNum, buildCombinedRowDiagramDataUri(imgs));
    }
  }

  return rowImageMap;
}
