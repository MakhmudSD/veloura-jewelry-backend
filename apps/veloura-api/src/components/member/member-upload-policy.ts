import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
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
