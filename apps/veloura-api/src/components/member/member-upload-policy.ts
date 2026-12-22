import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { mkdir, open, unlink } from 'fs/promises';
import { dirname } from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { Message } from '../../libs/enums/common.enum';

const uploadTargets = new Set(['member', 'product', 'article']);
const extensions: Record<string, string> = { 'image/png': '.png', 'image/jpg': '.jpg', 'image/jpeg': '.jpg', 'image/webp': '.webp' };

export function validateUploadTarget(target: String): void {
  if (typeof target !== 'string' || !uploadTargets.has(target)) throw new BadRequestException(Message.UPLOAD_FAILED);
}

export function safeUploadPath(target: String, mimetype: string): string {
  validateUploadTarget(target);
  if (!Object.hasOwnProperty.call(extensions, mimetype)) throw new BadRequestException(Message.PROVIDE_ALLOWED_FORMAT);
  return `uploads/${target}/${randomUUID()}${extensions[mimetype]}`;
}


// Only server-generated paths are passed here. Use exclusive creation and
// clean up our own partial file on a source (including size-limit) or sink error.
export async function writeUploadedImage(url: string, createReadStream: () => Readable): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let stream: Readable | undefined;
  try {
    await mkdir(dirname(url), { recursive: true });
    handle = await open(url, 'wx');
    stream = createReadStream();
    await pipeline(stream, handle.createWriteStream());
  } catch {
    stream?.destroy();
    if (handle) {
      await handle.close().catch(() => {});
      await unlink(url).catch(() => {});
    }
    throw new BadRequestException(Message.UPLOAD_FAILED);
  }
}
