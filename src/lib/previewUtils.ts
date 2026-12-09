import JSZip from 'jszip';
import { DriveItem } from '../types/drive';

export type PreviewKind = 'image' | 'spreadsheet' | 'text' | 'pdf' | 'unsupported';

export interface SpreadsheetSheet {
  name: string;
  rows: string[][];
  truncatedRows: boolean;
}

const TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'json',
  'jsonl',
  'js',
  'jsx',
  'ts',
  'tsx',
  'mjs',
  'cjs',
  'css',
  'scss',
  'html',
  'htm',
  'xml',
  'svg',
  'yaml',
  'yml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'env',
  'sh',
  'bash',
  'zsh',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'c',
  'cpp',
  'h',
  'hpp',
  'cs',
  'php',
  'sql',
  'log',
  'gitignore',
  'dockerfile',
]);

const IMAGE_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'gif',
  'webp',
  'bmp',
  'ico',
  'heic',
  'heif',
  'avif',
  'svg',
]);

function getExtension(name: string): string {
  const parts = name.toLowerCase().split('.');
  return parts.length > 1 ? parts[parts.length - 1] : '';
}

export function getPreviewKind(item: DriveItem): PreviewKind {
  const mime = item.effectiveMimeType.toLowerCase();
  const ext = getExtension(item.name);

  if (
    mime === 'application/vnd.google-apps.spreadsheet' ||
    mime === 'text/csv' ||
    mime === 'text/tab-separated-values' ||
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    ext === 'csv' ||
    ext === 'tsv' ||
    ext === 'xlsx'
  ) {
    return 'spreadsheet';
  }

  if (
    mime.startsWith('image/') ||
    mime === 'application/vnd.google-apps.drawing' ||
    IMAGE_EXTENSIONS.has(ext)
  ) {
    return 'image';
  }

  if (
    mime === 'application/vnd.google-apps.document' ||
    mime.startsWith('text/') ||
    mime.includes('json') ||
    mime.includes('xml') ||
    mime.includes('javascript') ||
    mime.includes('typescript') ||
    mime === 'application/vnd.google-apps.script' ||
    TEXT_EXTENSIONS.has(ext)
  ) {
    return 'text';
  }

  if (mime === 'application/pdf' || ext === 'pdf') {
    return 'pdf';
  }

  // If Google provides a thumbnail (e.g. Slides, video, docs), treat as thumbnail-capable image preview fallback
  if (item.thumbnailLink) {
    return 'image';
  }

  return 'unsupported';
}

export function getHighResThumbnailUrl(thumbnailLink?: string): string | null {
  if (!thumbnailLink) return null;
  if (/lh\d*\.googleusercontent\.com/i.test(thumbnailLink)) {
    return thumbnailLink.replace(/=s\d+(-[a-z0-9-]+)?$/i, '=s1400');
  }
  return thumbnailLink;
}

export function parseDelimitedText(
  text: string,
  preferredDelimiter?: string,
  maxRows = 250
): SpreadsheetSheet {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let delimiter = preferredDelimiter || ',';
  if (!preferredDelimiter) {
    const firstLine = lines.split('\n', 1)[0] || '';
    const tabs = (firstLine.match(/\t/g) || []).length;
    const commas = (firstLine.match(/,/g) || []).length;
    const semis = (firstLine.match(/;/g) || []).length;
    if (tabs > commas && tabs >= semis) delimiter = '\t';
    else if (semis > commas && semis > tabs) delimiter = ';';
  }

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let truncatedRows = false;

  for (let i = 0; i < lines.length; i++) {
    const ch = lines[i];

    if (inQuotes) {
      if (ch === '"') {
        if (lines[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (rows.length >= maxRows) {
        truncatedRows = i < lines.length - 1;
        break;
      }
    } else {
      cell += ch;
    }
  }

  if (!truncatedRows && (cell.length > 0 || row.length > 0)) {
    row.push(cell);
    rows.push(row);
  }

  return {
    name: 'Sheet 1',
    rows,
    truncatedRows,
  };
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/\d+/g, '').toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

export async function parseXlsxBlob(
  blob: Blob,
  maxRows = 250
): Promise<SpreadsheetSheet[]> {
  const zip = await JSZip.loadAsync(blob);
  const parser = new DOMParser();

  // Read shared strings
  const sharedStrings: string[] = [];
  const ssFile = zip.file('xl/sharedStrings.xml');
  if (ssFile) {
    const ssXml = await ssFile.async('text');
    const doc = parser.parseFromString(ssXml, 'application/xml');
    const sis = doc.getElementsByTagName('si');
    for (let i = 0; i < sis.length; i++) {
      const texts = sis[i].getElementsByTagName('t');
      let combined = '';
      for (let j = 0; j < texts.length; j++) {
        combined += texts[j].textContent || '';
      }
      sharedStrings.push(combined);
    }
  }

  // Read workbook sheet names & order
  const sheetEntries: Array<{ name: string; path: string }> = [];
  const wbFile = zip.file('xl/workbook.xml');
  const relsFile = zip.file('xl/_rels/workbook.xml.rels');

  const relTargets = new Map<string, string>();
  if (relsFile) {
    const relsXml = await relsFile.async('text');
    const relDoc = parser.parseFromString(relsXml, 'application/xml');
    const rels = relDoc.getElementsByTagName('Relationship');
    for (let i = 0; i < rels.length; i++) {
      const id = rels[i].getAttribute('Id') || '';
      const target = rels[i].getAttribute('Target') || '';
      if (id && target) {
        const clean = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
        relTargets.set(id, clean);
      }
    }
  }

  if (wbFile) {
    const wbXml = await wbFile.async('text');
    const wbDoc = parser.parseFromString(wbXml, 'application/xml');
    const sheets = wbDoc.getElementsByTagName('sheet');
    for (let i = 0; i < sheets.length; i++) {
      const name = sheets[i].getAttribute('name') || `Sheet ${i + 1}`;
      const rId =
        sheets[i].getAttribute('r:id') ||
        sheets[i].getAttributeNS(
          'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
          'id'
        ) ||
        '';
      const resolvedPath = relTargets.get(rId) || `xl/worksheets/sheet${i + 1}.xml`;
      sheetEntries.push({ name, path: resolvedPath });
    }
  }

  if (sheetEntries.length === 0) {
    const fallbackPaths = Object.keys(zip.files)
      .filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p))
      .sort();
    fallbackPaths.forEach((p, idx) => sheetEntries.push({ name: `Sheet ${idx + 1}`, path: p }));
  }

  const parsedSheets: SpreadsheetSheet[] = [];

  for (const entry of sheetEntries.slice(0, 8)) {
    const sheetFile = zip.file(entry.path);
    if (!sheetFile) continue;
    const xml = await sheetFile.async('text');
    const doc = parser.parseFromString(xml, 'application/xml');
    const rowEls = doc.getElementsByTagName('row');
    const rows: string[][] = [];
    const truncatedRows = rowEls.length > maxRows;
    const limit = Math.min(rowEls.length, maxRows);

    for (let r = 0; r < limit; r++) {
      const cellEls = rowEls[r].getElementsByTagName('c');
      const rowValues: string[] = [];

      for (let c = 0; c < cellEls.length; c++) {
        const cellEl = cellEls[c];
        const ref = cellEl.getAttribute('r') || '';
        const colIdx = ref ? colRefToIndex(ref) : c;
        const cellType = cellEl.getAttribute('t') || '';

        let val = '';
        if (cellType === 'inlineStr') {
          const tEls = cellEl.getElementsByTagName('t');
          for (let k = 0; k < tEls.length; k++) {
            val += tEls[k].textContent || '';
          }
        } else {
          const vEl = cellEl.getElementsByTagName('v')[0];
          const rawVal = vEl?.textContent || '';
          if (cellType === 's') {
            const idx = Number.parseInt(rawVal, 10);
            val = Number.isFinite(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : rawVal;
          } else if (cellType === 'b') {
            val = rawVal === '1' ? 'TRUE' : 'FALSE';
          } else {
            val = rawVal;
          }
        }

        while (rowValues.length < colIdx) rowValues.push('');
        rowValues[colIdx] = val;
      }

      rows.push(rowValues);
    }

    parsedSheets.push({
      name: entry.name,
      rows,
      truncatedRows,
    });
  }

  return parsedSheets;
}

export function getSpreadsheetColumnLabel(index: number): string {
  let label = '';
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}
