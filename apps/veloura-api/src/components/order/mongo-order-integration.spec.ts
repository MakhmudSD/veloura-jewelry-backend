import mongoose, { Connection, Model, Types } from 'mongoose';
import { randomBytes } from 'crypto';
import { BadRequestException, InternalServerErrorException } from '@nestjs/common';
import { OrderService } from './order.service';
import { ProductService } from '../product/product.service';
import { InventoryState, OrderStatus } from '../../libs/enums/orders.enum';
import { ProductStatus } from '../../libs/enums/product.enum';
import OrderSchema from '../../schemas/Order.model';
import OrderItemSchema from '../../schemas/OrderItem.model';
import ProductSchema from '../../schemas/Product.model';
import MemberSchema from '../../schemas/Member.model';

// Opt-in local CI fixture ONLY. Exact loopback URI is required, no arbitrary
// connection string is accepted and production env variables are never read.
// Each run creates a unique database and removes only that database.
const LOOPBACK_URI='mongodb://127.0.0.1:27017/veloura_inventory_ci?replicaSet=rs0&directConnection=true';
const enabled=process.env.VELOURA_TEST_MONGO!==undefined;
const suite=enabled?describe:describe.skip;
const key='12ab3456-7890-4abc-8def-0123456789ab';
const key2='12ab3456-7890-4abc-8def-0123456789ac';

suite('actual isolated MongoDB replica-set order transactions',()=>{
  let connection:Connection, orders:Model<any>, items:Model<any>, products:Model<any>, members:Model<any>, service:OrderService;
  const buyer=new Types.ObjectId(),other=new Types.ObjectId(),admin=new Types.ObjectId(),seller=new Types.ObjectId(),p1=new Types.ObjectId(),p2=new Types.ObjectId();
  const notifications={notify:jest.fn().mockResolvedValue({})};
  const points={addUserPoint:jest.fn()};
  const line=(productId=p1,itemQuantity=2,itemPrice=200000)=>({productId,itemQuantity,itemPrice}) as any;
  const create=(input=[line()],requestId?:string,owner=buyer)=>service.createOrder(owner as any,input,requestId);
  const stock=async(id=p1)=>{const product=await products.findById(id).exec();if(!product)throw new Error('Missing synthetic product');return product.productStock;};

  beforeAll(async()=>{
    if(process.env.VELOURA_TEST_MONGO!==LOOPBACK_URI)throw new Error('Only the explicit loopback CI replica set is allowed');
    const dbName='veloura_inventory_ci_'+randomBytes(8).toString('hex');
    connection=await mongoose.createConnection(LOOPBACK_URI,{
      dbName,serverSelectionTimeoutMS:5000,autoIndex:false,autoCreate:false,
    }).asPromise();
    orders=connection.model('Order',OrderSchema);items=connection.model('OrderItem',OrderItemSchema);
    products=connection.model('Product',ProductSchema);members=connection.model('Member',MemberSchema);
    // Transaction writes use existing collections, as in the deployed app.
    await Promise.all([orders,items,products,members].map(model=>model.createCollection()));
    service=new OrderService(orders,products,items,members,points as any,notifications as any,{} as any);
  },15000);

  beforeEach(async()=>{
    // Only synthetic documents in this run's freshly generated DB.
    await Promise.all([orders,items,products,members].map(model=>model.deleteMany({})));
    await members.collection.insertMany([
      {_id:buyer,memberNick:'Synthetic buyer'}, {_id:other,memberNick:'Synthetic other'},
      {_id:admin,memberNick:'Synthetic admin'}, {_id:seller,memberNick:'Synthetic seller'},
    ]);
    await products.collection.insertMany([p1,p2].map(_id=>({
      _id,productStatus:ProductStatus.AVAILABLE,productPrice:200000,productStock:3,
      productTitle:'Synthetic original',productImages:['synthetic.png'],memberId:seller,
    })));
    notifications.notify.mockClear();
  });

  afterAll(async()=>{
    if(connection){
      try { if(/^veloura_inventory_ci_[a-f0-9]{16}$/.test(connection.name))await connection.dropDatabase(); }
      finally {await connection.close();}
    }
  });

  it('creates request and line exactly once using real unique _id and transaction semantics',async()=>{
    const attempts=await Promise.allSettled([create([line()],key),create([line()],key)]);
    expect(attempts.some(result=>result.status==='fulfilled')).toBe(true);
    const replay=await create([line()],key); // explicit safe same-key replay
    expect(await orders.countDocuments()).toBe(1);
    expect(await items.countDocuments()).toBe(1);
    expect(await stock()).toBe(3);
    expect((await orders.findById(replay._id)).inventoryState).toBe(InventoryState.NONE);
    await expect(create([line(p1,1)],key)).rejects.toBeInstanceOf(BadRequestException);
    expect(notifications.notify.mock.calls.length).toBeLessThanOrEqual(2);
  },15000);

  it('aborts the real order insert if the line write fails',async()=>{
    const spy=jest.spyOn(items,'insertMany').mockRejectedValueOnce(new Error('synthetic line failure'));
    try {await expect(create()).rejects.toBeInstanceOf(InternalServerErrorException);}
    finally {spy.mockRestore();}
    expect(await orders.countDocuments()).toBe(0);
    expect(await items.countDocuments()).toBe(0);
  });

  it('prevents concurrent real reservations exceeding stock and releases only the winner once',async()=>{
    const first=await create([line()],key),second=await create([line()],key2,other);
    const results=await Promise.allSettled([
      service.processOrderByAdmin(admin as any,String(first._id)),service.processOrderByAdmin(admin as any,String(second._id)),
    ]);
    expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1);
    expect(await stock()).toBe(1);
    const reserved=await orders.find({inventoryState:InventoryState.RESERVED});
    expect(reserved).toHaveLength(1);
    await service.cancelOrderByAdmin(admin as any,String(reserved[0]._id));
    await service.cancelOrderByAdmin(admin as any,String(reserved[0]._id));
    expect(await stock()).toBe(3);
    expect((await orders.findById(reserved[0]._id)).inventoryState).toBe(InventoryState.RELEASED);
  },20000);

  it('rolls back a first real inventory decrement when a second line write fails',async()=>{
    const order=await create([line(p1),line(p2)]);
    const real=products.updateOne.bind(products);
    const spy=jest.spyOn(products,'updateOne').mockImplementation(((filter:any,update:any,options:any)=>{
      if(String(filter._id)===String(p2))return { exec:async()=>{throw new Error('synthetic second-line failure');} } as any;
      return real(filter,update,options);
    }) as any);
    try {await expect(service.processOrderByAdmin(admin as any,String(order._id))).rejects.toBeInstanceOf(InternalServerErrorException);}
    finally {spy.mockRestore();}
    expect(await stock(p1)).toBe(3);expect(await stock(p2)).toBe(3);
    expect((await orders.findById(order._id)).orderStatus).toBe(OrderStatus.PAUSE);
  });

  it('never restocks an actual legacy PROCESS record with missing reservation marker',async()=>{
    const old=new Types.ObjectId();
    await orders.collection.insertOne({_id:old,memberId:buyer,orderStatus:OrderStatus.PROCESS,orderTotal:430000,orderDelivery:30000});
    await service.cancelOrderByAdmin(admin as any,String(old));
    await service.cancelOrderByAdmin(admin as any,String(old));
    expect(await stock()).toBe(3);
    expect((await orders.findById(old)).orderStatus).toBe(OrderStatus.CANCEL);
  });

  it.each([false,true])('prevents hard deletion of reserved product (legacy string productId: %s) and permits after release',async legacy=>{
    const order=await create();
    if(legacy)await items.collection.updateOne({orderId:new Types.ObjectId(String(order._id))},{$set:{productId:String(p1)}});
    await service.processOrderByAdmin(admin as any,String(order._id));
    await products.updateOne({_id:p1},{$set:{productStatus:ProductStatus.DELETE}});
    const catalog=new ProductService(products,{} as any,{} as any,{} as any,items);
    await expect(catalog.removeProductByAdmin(p1 as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(await stock()).toBe(1);
    await service.cancelOrderByAdmin(admin as any,String(order._id));
    expect(await stock()).toBe(3);
    await catalog.removeProductByAdmin(p1 as any);
    expect(await products.findById(p1)).toBeNull();
    const history=await service.getMyOrders(buyer as any,{page:1,limit:10,orderStatus:OrderStatus.CANCEL});
    expect(history[0].orderItems?.[0].productData?.productTitle).toBe('Synthetic original');
  });

  it('shows snapshot price/title after catalog changes in actual aggregation',async()=>{
    const order=await create();
    await products.updateOne({_id:p1},{$set:{productPrice:300000,productTitle:'Synthetic changed'}});
    const history=await service.getMyOrders(buyer as any,{page:1,limit:10,orderStatus:OrderStatus.PAUSE});
    expect(history).toHaveLength(1);
    expect(String(history[0]._id)).toBe(String(order._id));
    expect(history[0].orderItems?.[0]).toMatchObject({itemPrice:200000,productData:{productTitle:'Synthetic original',productPrice:200000}});
  });
});
