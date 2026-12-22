import { BadRequestException } from '@nestjs/common';
import { createHash } from 'crypto';
import { Types } from 'mongoose';
import { OrderItemInput } from '../../libs/dto/orders/order.input.';

const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export function orderAttemptKey(memberId: string, requestId: string) {
  if (!uuidV4.test(requestId)) throw new BadRequestException('Invalid order request ID');
  const digest = sha256('veloura/order/v1:' + memberId.toLowerCase() + ':' + requestId.toLowerCase());
  return { id: new Types.ObjectId(digest.slice(0,24)), ledgerId: digest };
}

export function orderRequestIdentity(memberId: string, requestId: string | null | undefined, input: OrderItemInput[]) {
  if (requestId == null) return undefined; // Old clients keep their contract, no automatic replay.
  const identity = orderAttemptKey(memberId, requestId);
  const canonicalLines = input.map(line => ({
    productId: String(line.productId).toLowerCase(),
    quantity: line.itemQuantity,
    price: line.itemPrice,
  })).sort((a,b) => a.productId.localeCompare(b.productId));
  // Use existing unique _id index rather than introducing a production index
  // build. The buyer ID is server-authenticated; the raw request UUID is not stored.
  return { ...identity, fingerprint: sha256(JSON.stringify(canonicalLines)) };
}
