import { BadRequestException } from '@nestjs/common';
import { OrderItemInput } from '../../libs/dto/orders/order.input.';
import { ProductStatus } from '../../libs/enums/product.enum';

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
const MAX_LINE_ITEMS = 50;
const MAX_INT = 2147483647;

export function validateCart(items: OrderItemInput[]): string[] {
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_LINE_ITEMS) {
    throw new BadRequestException('Cart must contain 1–50 items');
  }
  const ids = new Set<string>();
  for (const item of items) {
    const id = String(item?.productId);
    if (!OBJECT_ID.test(id) || ids.has(id.toLowerCase())
      || !Number.isSafeInteger(item.itemQuantity) || item.itemQuantity < 1 || item.itemQuantity > 99
      || !Number.isSafeInteger(item.itemPrice) || item.itemPrice < 0 || item.itemPrice > MAX_INT) {
      throw new BadRequestException('Invalid or duplicate cart item');
    }
    ids.add(id.toLowerCase());
  }
  return [...ids];
}

export function validateCartAgainstProducts(input: OrderItemInput[], products: any[]) {
  const byId = new Map(products.map(product => [String(product._id).toLowerCase(), product]));
  let amount = 0;
  const items = input.map(item => {
    const product = byId.get(String(item.productId).toLowerCase());
    if (!product || product.productStatus !== ProductStatus.AVAILABLE
      || !Number.isSafeInteger(product.productStock) || product.productStock < item.itemQuantity) {
      throw new BadRequestException('Product is unavailable or quantity exceeds stock');
    }
    if (!Number.isSafeInteger(product.productPrice) || product.productPrice < 0
      || item.itemPrice !== product.productPrice) {
      throw new BadRequestException('Product price changed. Refresh your cart.');
    }
    amount += product.productPrice * item.itemQuantity;
    const sellerId = product.memberId?._id ?? product.memberId;
    return {
      productId: product._id, itemQuantity: item.itemQuantity, itemPrice: product.productPrice,
      productData: {
        _id: product._id, productTitle: product.productTitle, productPrice: product.productPrice,
        productImages: Array.isArray(product.productImages) ? product.productImages : [],
        memberId: sellerId, memberNick: product.memberId?.memberNick ?? '',
      },
    };
  });
  const delivery = amount < 500000 ? 30000 : 0;
  if (!Number.isSafeInteger(amount) || amount + delivery > MAX_INT) throw new BadRequestException('Order total exceeds allowed amount');
  return { amount, delivery, items };
}
