import type { Response } from 'express';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function updateCrc32(crc: number, buf: Uint8Array): number {
  let c = crc >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return c >>> 0;
}

function getDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

interface RecordedEntry {
  nameBuf: Buffer;
  dosTime: number;
  dosDate: number;
  crc: number;
  size: bigint;
  offset: bigint;
  zip64: boolean;
}

export class StreamingZip64Writer {
  private res: Response;
  private bytesWritten = 0n;
  private entries: RecordedEntry[] = [];

  constructor(res: Response) {
    this.res = res;
  }

  private async writeBuf(buf: Buffer): Promise<void> {
    if (buf.length === 0) return;
    this.bytesWritten += BigInt(buf.length);
    const ok = this.res.write(buf);
    if (!ok) {
      await new Promise<void>((resolve, reject) => {
        const onDrain = () => {
          cleanup();
          resolve();
        };
        const onClose = () => {
          cleanup();
          reject(new Error('Client disconnected during download stream.'));
        };
        const cleanup = () => {
          this.res.off('drain', onDrain);
          this.res.off('close', onClose);
        };
        this.res.once('drain', onDrain);
        this.res.once('close', onClose);
      });
    }
  }

  async beginEntry(
    zipPath: string,
    expectedSizeBytes?: number | null
  ): Promise<{
    writeChunk: (chunk: Uint8Array) => Promise<void>;
    endEntry: () => Promise<bigint>;
  }> {
    const cleanPath = zipPath.replace(/^\/+/, '') || 'file';
    const nameBuf = Buffer.from(cleanPath, 'utf8');
    const { dosTime, dosDate } = getDosTimeDate(new Date());
    const offset = this.bytesWritten;
    const expectZip64 =
      typeof expectedSizeBytes === 'number' && expectedSizeBytes >= 0xffffffff;

    // 30-byte Local File Header (STORE + Data Descriptor + UTF-8)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(expectZip64 ? 45 : 20, 4);
    lfh.writeUInt16LE(0x0808, 6); // bit 3 (data descriptor) + bit 11 (UTF-8)
    lfh.writeUInt16LE(0, 8); // method 0 = STORE
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(0, 14); // crc in descriptor
    lfh.writeUInt32LE(0, 18); // comp size in descriptor
    lfh.writeUInt32LE(0, 22); // uncomp size in descriptor
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra length

    await this.writeBuf(lfh);
    await this.writeBuf(nameBuf);

    let crc = 0xffffffff;
    let size = 0n;

    return {
      writeChunk: async (chunk: Uint8Array) => {
        if (chunk.byteLength === 0) return;
        crc = updateCrc32(crc, chunk);
        size += BigInt(chunk.byteLength);
        await this.writeBuf(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      },
      endEntry: async () => {
        const finalCrc = (crc ^ 0xffffffff) >>> 0;
        const zip64Sizes = expectZip64 || size >= 0xffffffffn;

        if (zip64Sizes) {
          const dd = Buffer.alloc(24);
          dd.writeUInt32LE(0x08074b50, 0);
          dd.writeUInt32LE(finalCrc, 4);
          dd.writeBigUInt64LE(size, 8);
          dd.writeBigUInt64LE(size, 16);
          await this.writeBuf(dd);
        } else {
          const dd = Buffer.alloc(16);
          dd.writeUInt32LE(0x08074b50, 0);
          dd.writeUInt32LE(finalCrc, 4);
          dd.writeUInt32LE(Number(size), 8);
          dd.writeUInt32LE(Number(size), 12);
          await this.writeBuf(dd);
        }

        this.entries.push({
          nameBuf,
          dosTime,
          dosDate,
          crc: finalCrc,
          size,
          offset,
          zip64: zip64Sizes,
        });

        return size;
      },
    };
  }

  async finalize(): Promise<bigint> {
    const cdOffset = this.bytesWritten;

    for (const entry of this.entries) {
      const needSize64 = entry.zip64 || entry.size >= 0xffffffffn;
      const needOffset64 = entry.offset >= 0xffffffffn;

      const extraParts: Buffer[] = [];
      if (needSize64) {
        const b = Buffer.alloc(16);
        b.writeBigUInt64LE(entry.size, 0);
        b.writeBigUInt64LE(entry.size, 8);
        extraParts.push(b);
      }
      if (needOffset64) {
        const b = Buffer.alloc(8);
        b.writeBigUInt64LE(entry.offset, 0);
        extraParts.push(b);
      }

      let extraBuf = Buffer.alloc(0);
      if (extraParts.length > 0) {
        const payload = Buffer.concat(extraParts);
        const header = Buffer.alloc(4);
        header.writeUInt16LE(0x0001, 0);
        header.writeUInt16LE(payload.length, 2);
        extraBuf = Buffer.concat([header, payload]);
      }

      const cdfh = Buffer.alloc(46);
      cdfh.writeUInt32LE(0x02014b50, 0);
      cdfh.writeUInt16LE(needSize64 || needOffset64 ? 45 : 20, 4); // version made by
      cdfh.writeUInt16LE(needSize64 || needOffset64 ? 45 : 20, 6); // version needed
      cdfh.writeUInt16LE(0x0808, 8); // flags
      cdfh.writeUInt16LE(0, 10); // method STORE
      cdfh.writeUInt16LE(entry.dosTime, 12);
      cdfh.writeUInt16LE(entry.dosDate, 14);
      cdfh.writeUInt32LE(entry.crc, 16);
      cdfh.writeUInt32LE(needSize64 ? 0xffffffff : Number(entry.size), 20);
      cdfh.writeUInt32LE(needSize64 ? 0xffffffff : Number(entry.size), 24);
      cdfh.writeUInt16LE(entry.nameBuf.length, 28);
      cdfh.writeUInt16LE(extraBuf.length, 30);
      cdfh.writeUInt16LE(0, 32); // file comment len
      cdfh.writeUInt16LE(0, 34); // disk number start
      cdfh.writeUInt16LE(0, 36); // internal attrs
      cdfh.writeUInt32LE(0, 38); // external attrs
      cdfh.writeUInt32LE(needOffset64 ? 0xffffffff : Number(entry.offset), 42);

      await this.writeBuf(cdfh);
      await this.writeBuf(entry.nameBuf);
      if (extraBuf.length > 0) {
        await this.writeBuf(extraBuf);
      }
    }

    const cdSize = this.bytesWritten - cdOffset;
    const totalEntries = BigInt(this.entries.length);
    const needZip64Eocd =
      cdOffset >= 0xffffffffn || cdSize >= 0xffffffffn || totalEntries >= 0xffffn;

    if (needZip64Eocd) {
      const zip64EocdOffset = this.bytesWritten;
      const eocd64 = Buffer.alloc(56);
      eocd64.writeUInt32LE(0x06064b50, 0);
      eocd64.writeBigUInt64LE(44n, 4);
      eocd64.writeUInt16LE(45, 12);
      eocd64.writeUInt16LE(45, 14);
      eocd64.writeUInt32LE(0, 16);
      eocd64.writeUInt32LE(0, 20);
      eocd64.writeBigUInt64LE(totalEntries, 24);
      eocd64.writeBigUInt64LE(totalEntries, 32);
      eocd64.writeBigUInt64LE(cdSize, 40);
      eocd64.writeBigUInt64LE(cdOffset, 48);
      await this.writeBuf(eocd64);

      const locator64 = Buffer.alloc(20);
      locator64.writeUInt32LE(0x07064b50, 0);
      locator64.writeUInt32LE(0, 4);
      locator64.writeBigUInt64LE(zip64EocdOffset, 8);
      locator64.writeUInt32LE(1, 16);
      await this.writeBuf(locator64);
    }

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(totalEntries >= 0xffffn ? 0xffff : Number(totalEntries), 8);
    eocd.writeUInt16LE(totalEntries >= 0xffffn ? 0xffff : Number(totalEntries), 10);
    eocd.writeUInt32LE(cdSize >= 0xffffffffn ? 0xffffffff : Number(cdSize), 12);
    eocd.writeUInt32LE(cdOffset >= 0xffffffffn ? 0xffffffff : Number(cdOffset), 16);
    eocd.writeUInt16LE(0, 20);
    await this.writeBuf(eocd);

    return this.bytesWritten;
  }
}
