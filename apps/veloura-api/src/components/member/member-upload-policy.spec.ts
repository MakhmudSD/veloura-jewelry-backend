import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { BadRequestException } from '@nestjs/common';
import { writeUploadedImage } from './member-upload-policy';

describe('upload stream cleanup', () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'veloura-upload-test-')); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('creates the allowed missing directory and writes a complete synthetic file', async () => {
    const file = join(root, 'product', 'synthetic.png');
    await writeUploadedImage(file, () => Readable.from([Buffer.from('synthetic')]));
    expect(await readFile(file, 'utf8')).toBe('synthetic');
  });

  it('removes its own partial output when input stream fails', async () => {
    const file = join(root, 'product', 'partial.png');
    const source = async function* () { yield Buffer.from('partial'); throw new Error('synthetic size limit'); };
    await expect(writeUploadedImage(file, () => Readable.from(source()))).rejects.toBeInstanceOf(BadRequestException);
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not overwrite or remove an existing path on collision', async () => {
    const file = join(root, 'existing.png');
    await writeFile(file, 'existing');
    await expect(writeUploadedImage(file, () => Readable.from(['replacement']))).rejects.toBeInstanceOf(BadRequestException);
    expect(await readFile(file, 'utf8')).toBe('existing');
  });
});
