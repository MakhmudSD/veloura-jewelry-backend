import { BadRequestException } from '@nestjs/common';

export function assertCatalogPagination(input: { page: number; limit: number }) {
  if (!Number.isInteger(input.page) || input.page < 1 || input.page > 10000
      || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
    throw new BadRequestException('Invalid pagination');
  }
}

// Search terms are literal text, never client-controlled regex patterns.
export function catalogSearchLiteral(value: string): string {
  if (typeof value !== 'string' || value.length > 100) throw new BadRequestException('Search is too long');
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}


// Stock is an available-to-reserve quantity; reserved units are excluded.
export function assertAvailableStock(value:unknown) {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>2147483647) {
    throw new BadRequestException('Available stock must be a nonnegative integer');
  }
}
