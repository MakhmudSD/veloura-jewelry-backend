import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { ProductStatus } from '../../libs/enums/product.enum';
import { validateCart, validateCartAgainstProducts } from './order-integrity';
import { assertAvailableStock, assertCatalogPagination, catalogSearchLiteral } from '../product/catalog-search-policy';
import { ProductService } from '../product/product.service';
import { safeUploadPath } from '../member/member-upload-policy';

const productId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const seller = new Types.ObjectId('cccccccccccccccccccccccc');
const product = {
  _id: productId, productTitle: 'Synthetic product', productPrice: 200000,
  productStatus: ProductStatus.AVAILABLE, productStock: 5,
  memberId: { _id: seller, memberNick: 'Synthetic store' },
};
const line = { productId, itemQuantity: 2, itemPrice: 200000 } as any;

describe('cart integrity policy (synthetic catalog fixtures)', () => {
  it.each([
    [], [{ ...line,itemPrice:-1 }], [{ ...line,itemQuantity:0 }], [{ ...line,itemQuantity:100 }],
    [{ ...line,productId:'invalid' }], [line,line], Array.from({length:51},()=>line),
  ].map(cart=>({cart})))('rejects invalid input shape', ({cart}) => expect(()=>validateCart(cart)).toThrow(BadRequestException));
  it('derives amount and snapshots from catalog only', () => {
    expect(validateCart([line])).toEqual([productId]);
    expect(validateCartAgainstProducts([line],[product])).toMatchObject({
      amount:400000,delivery:30000,items:[{productId,itemQuantity:2,itemPrice:200000,productData:{productTitle:'Synthetic product',memberId:seller}}],
    });
  });
  it.each([[[],line],[[{...product,productStatus:ProductStatus.SOLD}],line],[[product],{...line,itemQuantity:6}],[[product],{...line,itemPrice:1}],[[{...product,productPrice:2147483647}],{...line,itemPrice:2147483647}]])
    ('rejects unavailable, mismatched-price or excessive order totals', (products,cartLine)=>expect(()=>validateCartAgainstProducts([cartLine as any],products as any[])).toThrow(BadRequestException));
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
    const service = new ProductService({ aggregate } as any, {} as any, {} as any, {} as any, {} as any);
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
  it('rejects invalid available stock before store/admin product writes',async()=>{
    for(const value of [-1,1.5,null,2147483648,NaN])expect(()=>assertAvailableStock(value)).toThrow(BadRequestException);
    expect(()=>assertAvailableStock(0)).not.toThrow();
    const service=new ProductService({} as any,{} as any,{} as any,{} as any,{} as any);
    await expect(service.updateProduct(seller as any,{productStock:null} as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updateProductByAdmin({productStock:-1} as any)).rejects.toBeInstanceOf(BadRequestException);
  });
  it('only accepts known uploader directories and MIME-derived safe file extensions', () => {
    for (const target of ['article', 'product', 'member']) {
      expect(safeUploadPath(target, 'image/png')).toMatch(new RegExp('^uploads/'+target+'/[a-f0-9-]+\\.png$'));
    }
    expect(() => safeUploadPath('../other', 'image/png')).toThrow(BadRequestException);
    expect(() => safeUploadPath('product', 'text/html')).toThrow(BadRequestException);
  });
});
