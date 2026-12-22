import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { OrderService } from './order.service';
import { ProductStatus } from '../../libs/enums/product.enum';
import { OrderStatus } from '../../libs/enums/orders.enum';
import { validateCart, validateCartAgainstProducts } from './order-integrity';
import { assertCatalogPagination, catalogSearchLiteral } from '../product/catalog-search-policy';
import { ProductService } from '../product/product.service';
import { safeUploadPath } from '../member/member-upload-policy';

const productId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const buyer = new Types.ObjectId('bbbbbbbbbbbbbbbbbbbbbbbb') as any;
const seller = new Types.ObjectId('cccccccccccccccccccccccc');
const orderId = 'dddddddddddddddddddddddd';
const product = {
  _id: productId, productTitle: 'Synthetic product', productPrice: 200000,
  productStatus: ProductStatus.AVAILABLE, productStock: 5,
  memberId: { _id: seller, memberNick: 'Synthetic store' },
};
const line = { productId, itemQuantity: 2, itemPrice: 200000 } as any;

describe('order integrity before writes (synthetic model fixtures)', () => {
  let order: any, products: any, items: any, members: any, notifications: any, points: any, service: OrderService;
  beforeEach(() => {
    order = {
      create: jest.fn().mockResolvedValue({ _id: orderId }),
      findOneAndUpdate: jest.fn().mockReturnValue({ exec: async () => ({ _id: orderId }) }),
      deleteOne: jest.fn().mockResolvedValue({}),
    };
    products = {
      find: jest.fn().mockReturnValue({ populate: () => ({ lean: () => ({ exec: async () => [product] }) }) }),
    };
    items = { insertMany: jest.fn().mockResolvedValue([]), deleteMany: jest.fn().mockResolvedValue({}) };
    members = { findById: jest.fn().mockReturnValue({ select: () => ({ lean: async () => ({ memberNick: 'Synthetic buyer' }) }) }), find: jest.fn().mockReturnValue({ lean: async () => [{ _id: seller }] }) };
    points = { addUserPoint: jest.fn() };
    notifications = { notify: jest.fn().mockResolvedValue({}) };
    service = new OrderService(order, products, items, members, points, notifications, {} as any);
  });

  it.each([
    [],
    [{ ...line, itemPrice: 1 }],
    [{ ...line, itemQuantity: 0 }],
    [{ ...line, itemQuantity: 100 }],
    [{ ...line, itemQuantity: 6 }],
    [{ ...line, productId: 'invalid' }],
    [line, line],
    Array.from({ length: 51 }, () => line),
  ].map(cart => ({ cart })))('rejects invalid cart before any order or notification write', async ({cart}) => {
    await expect(service.createOrder(buyer, cart)).rejects.toBeInstanceOf(BadRequestException);
    expect(order.create).not.toHaveBeenCalled();
    expect(items.insertMany).not.toHaveBeenCalled();
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('creates totals and item snapshots from one authoritative product lookup', async () => {
    await service.createOrder(buyer, [line]);
    expect(products.find).toHaveBeenCalledTimes(1);
    expect(order.create).toHaveBeenCalledWith({ orderTotal: 430000, orderDelivery: 30000, memberId: buyer });
    expect(items.insertMany).toHaveBeenCalledWith([{
      orderId, productId, itemQuantity: 2, itemPrice: 200000,
      productData: { _id: productId, productTitle: 'Synthetic product', productPrice: 200000, productImages: [], memberId: seller, memberNick: 'Synthetic store' },
    }]);
    expect(notifications.notify).toHaveBeenCalledTimes(2);
  });

  it('does not turn saved orders into failed responses when ancillary notifications fail', async () => {
    notifications.notify.mockRejectedValueOnce(new Error('synthetic outage'));
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(service.createOrder(buyer, [line])).resolves.toEqual({ _id: orderId });
      expect(order.create).toHaveBeenCalledTimes(1);
      expect(order.deleteOne).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });

  it('rejects missing, sold, or excessive totals', () => {
    validateCart([line]);
    expect(() => validateCartAgainstProducts([line], [])).toThrow(BadRequestException);
    expect(() => validateCartAgainstProducts([line], [{ ...product, productStatus: ProductStatus.SOLD }])).toThrow(BadRequestException);
    expect(() => validateCartAgainstProducts([{ ...line, itemPrice: 2147483647 }], [{ ...product, productPrice: 2147483647 }])).toThrow(BadRequestException);
  });

  it.each([OrderStatus.PROCESS, OrderStatus.FINISH, OrderStatus.PAUSE])('denies client status %s and never grants points', async status => {
    await expect(service.updateOrder(buyer, { orderId, orderStatus: status } as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(order.findOneAndUpdate).not.toHaveBeenCalled();
    expect(points.addUserPoint).not.toHaveBeenCalled();
  });
  it('atomically scopes cancel/delete to buyer and permitted previous state, hides absent/foreign order', async () => {
    await service.updateOrder(buyer, { orderId, orderStatus: OrderStatus.CANCEL } as any);
    const filter = order.findOneAndUpdate.mock.calls[0][0];
    expect(String(filter._id)).toBe(orderId);
    expect(String(filter.memberId)).toBe(String(buyer));
    expect(filter.orderStatus.$in).toEqual([OrderStatus.PAUSE, OrderStatus.PROCESS]);
    order.findOneAndUpdate.mockReturnValue({ exec: async () => null });
    await expect(service.updateOrder(buyer, { orderId, orderStatus: OrderStatus.DELETE } as any)).rejects.toBeInstanceOf(NotFoundException);
    expect(order.findOneAndUpdate.mock.calls[1][0].orderStatus.$in).toEqual([OrderStatus.FINISH, OrderStatus.CANCEL]);
    expect(points.addUserPoint).not.toHaveBeenCalled();
  });
});

describe('bounded public catalog and uploads', () => {
  it('preserves normal storefront pagination and treats regex characters literally', () => {
    expect(() => assertCatalogPagination({ page: 1, limit: 10 })).not.toThrow();
    expect(() => assertCatalogPagination({ page: 1, limit: 101 })).toThrow(BadRequestException);
    expect(() => assertCatalogPagination({ page: 10001, limit: 10 })).toThrow(BadRequestException);
    expect(new RegExp(catalogSearchLiteral('A.*(B)'), 'i').test('a.*(b)')).toBe(true);
    expect(new RegExp(catalogSearchLiteral('A.*(B)'), 'i').test('AnyB')).toBe(false);
    expect(() => catalogSearchLiteral('x'.repeat(101))).toThrow(BadRequestException);
  });
  it('accepts a signed-out catalog request with valid filters and rejects costly input before aggregation', async () => {
    const aggregate = jest.fn().mockReturnValue({ exec: async () => [{ list: [], metaCounter: [{ total: 0 }] }] });
    const service = new ProductService({ aggregate } as any, {} as any, {} as any, {} as any);
    await expect(service.getProducts(null as any, { page: 1, limit: 101, search: {} })).rejects.toBeInstanceOf(BadRequestException);
    expect(aggregate).not.toHaveBeenCalled();
    await expect(service.getProducts(null as any, { page: 1, limit: 10, search: { options: ['invalid-option'] } })).rejects.toBeInstanceOf(BadRequestException);
    expect(aggregate).not.toHaveBeenCalled();
    await expect(service.getProducts(null as any, { page: 1, limit: 10, search: { text: 'A.*', colorList: 'Blue', originList: 'Korea' } })).resolves.toEqual({ list: [], metaCounter: [{ total: 0 }] });
    const match = aggregate.mock.calls[0][0][0].$match;
    expect(match.productStatus).toBe(ProductStatus.AVAILABLE);
    expect(match.productColor).toBe('Blue');
    expect(match.productOrigin).toBe('Korea');
    expect(match.productTitle.$regex.test('A.*')).toBe(true);
    expect(match.productTitle.$regex.test('Arbitrary')).toBe(false);
  });
  it('only accepts known uploader directories and MIME-derived safe file extensions', () => {
    for (const target of ['article', 'product', 'member']) {
      expect(safeUploadPath(target, 'image/png')).toMatch(new RegExp('^uploads/'+target+'/[a-f0-9-]+\\.png$'));
    }
    expect(() => safeUploadPath('../other', 'image/png')).toThrow(BadRequestException);
    expect(() => safeUploadPath('product', 'text/html')).toThrow(BadRequestException);
  });
});
