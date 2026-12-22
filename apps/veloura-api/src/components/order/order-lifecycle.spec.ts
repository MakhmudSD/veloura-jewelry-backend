import { BadRequestException, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { InventoryState, OrderStatus } from '../../libs/enums/orders.enum';
import { ProductStatus } from '../../libs/enums/product.enum';
import { OrderService } from './order.service';
import { orderRequestIdentity } from './order-idempotency';
import { OrderAttemptStatus } from '../../libs/dto/orders/order-attempt';

const BUYER='aaaaaaaaaaaaaaaaaaaaaaaa', OTHER='bbbbbbbbbbbbbbbbbbbbbbbb', ADMIN='cccccccccccccccccccccccc',
  SELLER='dddddddddddddddddddddddd', P1='eeeeeeeeeeeeeeeeeeeeeeee', P2='ffffffffffffffffffffffff';
const KEY='12ab3456-7890-4abc-8def-0123456789ab', KEY2='12ab3456-7890-4abc-8def-0123456789ac';
const line=(productId=P1,itemQuantity=2,itemPrice=200000)=>({productId,itemQuantity,itemPrice}) as any;
type Row=Record<string,any>;
type State={attempts:Row[];orders:Row[];items:Row[];products:Row[]};
function equal(a:any,b:any) { return a==null || b==null ? a==null && b==null : String(a)===String(b); }
function match(row:Row,filter:Row):boolean {
  return Object.entries(filter).every(([key,value])=>{
    const current=row[key];
    if(value && typeof value==='object' && ('$in' in value || '$ne' in value || '$gte' in value || '$lte' in value)) {
      return (!('$in' in value)||value.$in.some(v=>equal(v,current)))
        && (!('$ne' in value)||!equal(value.$ne,current))
        && (!('$gte' in value)||current>=value.$gte) && (!('$lte' in value)||current<=value.$lte);
    }
    return equal(current,value);
  });
}

// Transaction fixture models snapshot isolation, commit conflicts and rollback.
// This deliberately uses no MongoDB or network. Every write API asserts use
// of the session for multi-document operations.
class Fixture {
  state:State={attempts:[],orders:[],items:[],products:[
    {_id:P1,productStatus:ProductStatus.AVAILABLE,productPrice:200000,productStock:3,productTitle:'Synthetic one',productImages:[],memberId:SELLER},
    {_id:P2,productStatus:ProductStatus.AVAILABLE,productPrice:200000,productStock:3,productTitle:'Synthetic two',productImages:[],memberId:SELLER},
  ]};
  version=0;counter=1;unsupported=false;failItemWrite=false;failStockProduct?:string;loseCommitAck=false;
  starts=0;commits=0;aborts=0;writes=0;
  notifications={notify:jest.fn().mockResolvedValue({})};
  points={addUserPoint:jest.fn()};
  private clone<T>(value:T):T {return structuredClone(value);}
  private id() {return (this.counter++).toString(16).padStart(24,'0');}
  private session() {
    const f=this;
    return {
      snapshot:null as State|null,base:0,active:false,dirty:false,
      startTransaction(){f.starts++;if(f.unsupported)throw new Error('transactions unsupported');this.snapshot=f.clone(f.state);this.base=f.version;this.active=true;},
      inTransaction(){return this.active;},
      async commitTransaction(){
        if(this.dirty && f.version!==this.base)throw new Error('write conflict');
        if(this.dirty){f.state=this.snapshot!;f.version++;}
        this.active=false;f.commits++;
        if(f.loseCommitAck){f.loseCommitAck=false;throw new Error('unknown commit result');}
      },
      async abortTransaction(){this.active=false;f.aborts++;},
      async endSession(){this.active=false;},
    };
  }
  private data(session:any):State {return session?.snapshot??this.state;}
  private write(session:any,requiresSession=false) {
    if(requiresSession && !session?.active)throw new Error('missing transaction on write');
    this.writes++;
    if(session) {if(!session.active)throw new Error('inactive session');session.dirty=true;}
    else this.version++;
  }
  query<T>(get:(session:any,limit:number,skip:number)=>T,initial?:any) {
    let session=initial,limit=Infinity,skip=0;
    const self={
      session(s:any){session=s;return self;},readConcern(){return self;},populate(){return self;},lean(){return self;},sort(){return self;},
      limit(l:number){limit=l;return self;},skip(s:number){skip=s;return self;},
      async exec(){return get(session,limit,skip);},
    };
    return self;
  }
  orders={
    db:{startSession:async()=>this.session()},
    findOne:(q:Row)=>this.query(s=>this.data(s).orders.find(row=>match(row,q))??null),
    findById:(id:any)=>this.query(s=>this.data(s).orders.find(row=>equal(row._id,id))??null),
    find:(q:Row)=>this.query((s,l,k)=>this.data(s).orders.filter(row=>match(row,q)).slice(k,k+l)),
    create:async (docs:Row[],opts:Row)=>{
      const s=opts.session;this.write(s,true);
      return docs.map(doc=>{
        const id=String(doc._id??this.id());
        if(this.data(s).orders.some(row=>row._id===id))throw new Error('duplicate key');
        const row={...doc,_id:id,memberId:String(doc.memberId),createdAt:new Date(),updatedAt:new Date()};
        this.data(s).orders.push(row);return row;
      });
    },
    findOneAndUpdate:(q:Row,update:Row,opts:Row)=>this.query(s=>{
      const row=this.data(s).orders.find(r=>match(r,q));if(!row)return null;
      this.write(s);Object.assign(row,update.$set);return row;
    },opts.session),
    aggregate:jest.fn().mockReturnValue({exec:async()=>[]}),
  };
  attempts={
    findById:(id:any)=>this.query(s=>this.data(s).attempts.find(row=>equal(row._id,id))??null),
    create:async(docs:Row[],opts:Row)=>{
      const s=opts.session;this.write(s,true);
      for(const doc of docs){
        if(this.data(s).attempts.some(row=>row._id===doc._id))throw new Error('duplicate key');
        this.data(s).attempts.push({...doc});
      }
      return docs;
    },
  };
  products={
    find:(q:Row)=>this.query(s=>this.data(s).products.filter(r=>match(r,q))),
    updateOne:(q:Row,update:Row,opts:Row)=>this.query(s=>{
      if(String(q._id)===this.failStockProduct)return {modifiedCount:0};
      const row=this.data(s).products.find(r=>match(r,q));if(!row)return {modifiedCount:0};
      this.write(s,true);row.productStock+=update.$inc.productStock;return {modifiedCount:1};
    },opts.session),
  };
  items={
    find:(q:Row)=>this.query((s,l)=>this.data(s).items.filter(r=>match(r,q)).slice(0,l)),
    insertMany:async(docs:Row[],opts:Row)=>{
      const s=opts.session;this.write(s,true);
      for(const doc of docs){
        this.data(s).items.push({...doc,_id:this.id(),orderId:String(doc.orderId),productId:String(doc.productId)});
        if(this.failItemWrite)throw new Error('synthetic partial line write');
      }
    },
  };
  members={
    findById:()=>({select:()=>({lean:async()=>({memberNick:'Synthetic buyer'})})}),
    find:()=>({lean:async()=>[{_id:SELLER}]}),
  };
  service=new OrderService(this.orders as any,this.products as any,this.items as any,this.members as any,this.points as any,this.notifications as any,{} as any,this.attempts as any);
  stock(id=P1){return this.state.products.find(p=>p._id===id)!.productStock;}
  order(id:string){return this.state.orders.find(o=>o._id===id)!;}
  async create(input=[line()],key?:string,buyer=BUYER){return this.service.createOrder(buyer as any,input,key);}
}

describe('unpaid order transactional integrity and idempotency',()=>{
  it('creates authoritative unpaid request and lines atomically without reserving stock',async()=>{
    const f=new Fixture(),order=await f.create();
    expect(order).toMatchObject({orderStatus:OrderStatus.PAUSE,inventoryState:InventoryState.NONE,orderTotal:430000});
    expect(f.state.items[0]).toMatchObject({orderId:order._id,itemPrice:200000,itemQuantity:2});
    expect(f.stock()).toBe(3);expect(f.commits).toBe(1);
    expect(f.notifications.notify).toHaveBeenCalledTimes(2);
  });
  it('rejects forged pricing before writes and rolls back a partial line failure',async()=>{
    const f=new Fixture();
    await expect(f.create([line(P1,2,1)])).rejects.toBeInstanceOf(BadRequestException);
    expect(f.writes).toBe(0);
    f.failItemWrite=true;
    await expect(f.create([line()])).rejects.toBeInstanceOf(InternalServerErrorException);
    expect(f.state.orders).toHaveLength(0);expect(f.state.items).toHaveLength(0);
    expect(f.aborts).toBe(2);expect(f.notifications.notify).not.toHaveBeenCalled();
  });
  it('fails closed on a deployment without transaction support, no nontransaction fallback',async()=>{
    const f=new Fixture();f.unsupported=true;
    await expect(f.create()).rejects.toBeInstanceOf(InternalServerErrorException);
    expect(f.writes).toBe(0);expect(f.state.orders).toHaveLength(0);
  });
  it('replays identical requests even after price changes, rejects reused ID for a changed cart and isolates buyers',async()=>{
    const f=new Fixture(),order=await f.create([line()],KEY);
    f.state.products[0].productPrice=300000;
    expect((await f.create([line()],KEY))._id).toBe(order._id);
    await expect(f.create([line(P1,1,200000)],KEY)).rejects.toBeInstanceOf(BadRequestException);
    f.state.products[0].productPrice=200000;
    expect((await f.create([line()],KEY,OTHER))._id).not.toBe(order._id);
    expect(f.state.orders).toHaveLength(2);
    expect(orderRequestIdentity(BUYER,KEY,[line(P1),line(P2)])?.fingerprint)
      .toBe(orderRequestIdentity(BUYER,KEY,[line(P2),line(P1)])?.fingerprint);
    expect(()=>orderRequestIdentity(BUYER,'forged',[])).toThrow(BadRequestException);
  });
  it('concurrent same-key requests reconcile one committed order and notify only once',async()=>{
    const f=new Fixture(),results=await Promise.all([f.create([line()],KEY),f.create([line()],KEY)]);
    expect(results[0]._id).toBe(results[1]._id);expect(f.state.orders).toHaveLength(1);
    expect(f.state.items).toHaveLength(1);expect(f.notifications.notify).toHaveBeenCalledTimes(2);
  });
  it('reconciles a lost commit acknowledgement without duplicating a saved request',async()=>{
    const f=new Fixture();f.loseCommitAck=true;
    const order=await f.create([line()],KEY);
    expect((await f.create([line()],KEY))._id).toBe(order._id);expect(f.state.orders).toHaveLength(1);
    expect(f.notifications.notify).not.toHaveBeenCalled(); // safe, at-most-once after confirmed commit
  });
  it('explicitly abandons an unresolved attempt without an order, blocks delayed retries, and isolates buyers',async()=>{
    const f=new Fixture();
    expect(await f.service.abandonOrderAttempt(BUYER as any,KEY)).toEqual({status:OrderAttemptStatus.ABANDONED});
    await expect(f.create([line()],KEY)).rejects.toBeInstanceOf(BadRequestException);
    expect(await f.service.abandonOrderAttempt(BUYER as any,KEY)).toEqual({status:OrderAttemptStatus.ABANDONED});
    expect(f.state.orders).toHaveLength(0); expect(f.state.items).toHaveLength(0);
    expect(f.state.attempts).toHaveLength(1);
    const other=await f.create([line()],KEY,OTHER);
    expect((await f.service.abandonOrderAttempt(OTHER as any,KEY)).order?._id).toBe(other._id);
  });
  it('bounds abandonment attempts before any additional transaction work',async()=>{
    const f=new Fixture();
    for(let i=0;i<5;i++)await f.service.abandonOrderAttempt(BUYER as any,KEY);
    const starts=f.starts;
    await expect(f.service.abandonOrderAttempt(BUYER as any,KEY2)).rejects.toMatchObject({status:429});
    expect(f.starts).toBe(starts);expect(f.state.attempts).toHaveLength(1);
    expect(await f.service.abandonOrderAttempt(OTHER as any,KEY2)).toEqual({status:OrderAttemptStatus.ABANDONED});
  });
  it('returns an existing committed order, including legacy keyed orders without a ledger',async()=>{
    const f=new Fixture(),order=await f.create([line()],KEY);
    f.state.attempts=[];
    expect(await f.service.abandonOrderAttempt(BUYER as any,KEY)).toMatchObject({status:OrderAttemptStatus.COMMITTED,order:{_id:order._id}});
    expect(f.state.orders).toHaveLength(1);expect(f.state.attempts).toHaveLength(0);
  });
  it('reconciles lost acknowledgement on abandonment and refuses unknown nontransactional outcome',async()=>{
    const f=new Fixture();f.loseCommitAck=true;
    expect(await f.service.abandonOrderAttempt(BUYER as any,KEY)).toEqual({status:OrderAttemptStatus.ABANDONED});
    f.unsupported=true;
    await expect(f.service.abandonOrderAttempt(BUYER as any,KEY2)).rejects.toBeInstanceOf(InternalServerErrorException);
    expect(f.state.attempts).toHaveLength(1);
  });
  it('permits explicit durable abandonment after a rolled-back keyed creation',async()=>{
    const f=new Fixture();f.failItemWrite=true;
    await expect(f.create([line()],KEY)).rejects.toBeInstanceOf(InternalServerErrorException);
    expect(f.state.orders).toHaveLength(0);expect(f.state.attempts).toHaveLength(0);
    expect(await f.service.abandonOrderAttempt(BUYER as any,KEY)).toEqual({status:OrderAttemptStatus.ABANDONED});
    f.failItemWrite=false;await expect(f.create([line()],KEY)).rejects.toBeInstanceOf(BadRequestException);
  });
  it('keeps owner history scoped, uses snapshot-first display and bounds admin list/detail',async()=>{
    const f=new Fixture(),order=await f.create();
    await f.service.getMyOrders(BUYER as any,{page:1,limit:10,orderStatus:OrderStatus.PAUSE});
    const stages=f.orders.aggregate.mock.calls[0][0];
    expect(String(stages[0].$match.memberId)).toBe(BUYER);
    expect(stages.find((x:any)=>x.$addFields).$addFields['orderItems.productData'].$cond[1].$mergeObjects)
      .toEqual(['$productData','$orderItems.productData']);
    expect(await f.service.getOrdersByAdmin({page:1,limit:10,orderStatus:OrderStatus.FINISH})).toEqual([]);
    expect((await f.service.getOrdersByAdmin({page:1,limit:10,orderStatus:OrderStatus.PAUSE}))[0]._id).toBe(order._id);
    expect((await f.service.getOrderByAdmin(order._id)).orderItems).toHaveLength(1);
    await expect(f.service.getOrdersByAdmin({page:1,limit:101})).rejects.toBeInstanceOf(BadRequestException);
  });
  it('does not turn a confirmed order into a failed response if ancillary notifications fail',async()=>{
    const f=new Fixture();f.notifications.notify.mockRejectedValueOnce(new Error('synthetic'));
    const spy=jest.spyOn(console,'error').mockImplementation(()=>{});
    try { await expect(f.create()).resolves.toMatchObject({orderStatus:OrderStatus.PAUSE});expect(f.state.orders).toHaveLength(1); } finally {spy.mockRestore();}
  });
});

describe('inventory reservation state machine',()=>{
  it('processes once, replays process, then restores once on owner cancellation',async()=>{
    const f=new Fixture(),order=await f.create();
    const first=await f.service.processOrderByAdmin(ADMIN as any,order._id);
    expect(first).toMatchObject({orderStatus:OrderStatus.PROCESS,inventoryState:InventoryState.RESERVED});
    expect(f.stock()).toBe(1);
    await f.service.processOrderByAdmin(ADMIN as any,order._id);expect(f.stock()).toBe(1);
    await expect(f.service.updateOrder(OTHER as any,{orderId:order._id,orderStatus:OrderStatus.CANCEL} as any)).rejects.toBeInstanceOf(NotFoundException);
    const cancelled=await f.service.updateOrder(BUYER as any,{orderId:order._id,orderStatus:OrderStatus.CANCEL} as any);
    expect(cancelled).toMatchObject({inventoryState:InventoryState.RELEASED,orderStatus:OrderStatus.CANCEL});
    expect(f.stock()).toBe(3);
    await f.service.updateOrder(BUYER as any,{orderId:order._id,orderStatus:OrderStatus.CANCEL} as any);expect(f.stock()).toBe(3);
    await f.service.updateOrder(BUYER as any,{orderId:order._id,orderStatus:OrderStatus.DELETE} as any);
    expect(f.order(order._id).orderStatus).toBe(OrderStatus.DELETE);
  });
  it('uses transactional rollback when a second product cannot reserve',async()=>{
    const f=new Fixture(),order=await f.create([line(P1),line(P2)]);
    f.failStockProduct=P2;
    await expect(f.service.processOrderByAdmin(ADMIN as any,order._id)).rejects.toBeInstanceOf(BadRequestException);
    expect(f.stock(P1)).toBe(3);expect(f.stock(P2)).toBe(3);
    expect(f.order(order._id)).toMatchObject({orderStatus:OrderStatus.PAUSE,inventoryState:InventoryState.NONE});
  });
  it('parallel orders cannot both reserve the same scarce stock',async()=>{
    const f=new Fixture(),a=await f.create([line()],KEY),b=await f.create([line()],KEY2,OTHER);
    const results=await Promise.allSettled([f.service.processOrderByAdmin(ADMIN as any,a._id),f.service.processOrderByAdmin(ADMIN as any,b._id)]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(f.stock()).toBe(1);
    expect(f.state.orders.filter(o=>o.inventoryState===InventoryState.RESERVED)).toHaveLength(1);
    const pending=f.state.orders.find(o=>o.orderStatus===OrderStatus.PAUSE)!;
    await expect(f.service.processOrderByAdmin(ADMIN as any,pending._id)).rejects.toBeInstanceOf(BadRequestException);
  });
  it('completion consumes an existing reservation without charging stock again or awarding points',async()=>{
    const f=new Fixture(),order=await f.create();
    await expect(f.service.finishOrderByAdmin(ADMIN as any,order._id)).rejects.toBeInstanceOf(BadRequestException);
    await f.service.processOrderByAdmin(ADMIN as any,order._id);
    const done=await f.service.finishOrderByAdmin(ADMIN as any,order._id);
    expect(done).toMatchObject({orderStatus:OrderStatus.FINISH,inventoryState:InventoryState.CONSUMED});
    await f.service.finishOrderByAdmin(ADMIN as any,order._id);
    await expect(f.service.cancelOrderByAdmin(ADMIN as any,order._id)).rejects.toBeInstanceOf(BadRequestException);
    expect(f.stock()).toBe(1);expect(f.points.addUserPoint).not.toHaveBeenCalled();
  });
  it('racing finish and cancel do not both consume and release the same reservation',async()=>{
    const f=new Fixture(),order=await f.create();
    await f.service.processOrderByAdmin(ADMIN as any,order._id);
    const result=await Promise.allSettled([
      f.service.cancelOrderByAdmin(ADMIN as any,order._id),
      f.service.finishOrderByAdmin(ADMIN as any,order._id),
    ]);
    expect(result.filter(item=>item.status==='fulfilled')).toHaveLength(1);
    const final=f.order(order._id);
    if(final.orderStatus===OrderStatus.FINISH){expect(final.inventoryState).toBe(InventoryState.CONSUMED);expect(f.stock()).toBe(1);}
    else {expect(final.orderStatus).toBe(OrderStatus.CANCEL);expect(final.inventoryState).toBe(InventoryState.RELEASED);expect(f.stock()).toBe(3);}
  });
  it.each([OrderStatus.PAUSE,OrderStatus.PROCESS,OrderStatus.FINISH])('buyer cannot forge status %s',async status=>{
    const f=new Fixture(),order=await f.create();const before=f.writes;
    await expect(f.service.updateOrder(BUYER as any,{orderId:order._id,orderStatus:status} as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(f.writes).toBe(before);expect(f.points.addUserPoint).not.toHaveBeenCalled();
  });
  it('legacy PROCESS with no marker cannot be completed or retro-reserved, and cancellation never restocks it',async()=>{
    const f=new Fixture(),order=await f.create();
    const old=f.order(order._id);old.orderStatus=OrderStatus.PROCESS;delete old.inventoryState;
    await expect(f.service.finishOrderByAdmin(ADMIN as any,order._id)).rejects.toBeInstanceOf(BadRequestException);
    await expect(f.service.processOrderByAdmin(ADMIN as any,order._id)).rejects.toBeInstanceOf(BadRequestException);
    await f.service.cancelOrderByAdmin(ADMIN as any,order._id);expect(f.stock()).toBe(3);
    await f.service.cancelOrderByAdmin(ADMIN as any,order._id);expect(f.stock()).toBe(3);
  });
  it('legacy malformed totals cannot be processed and release failure rolls back all stock increments',async()=>{
    const f=new Fixture(),order=await f.create();
    f.order(order._id).orderTotal=1;
    await expect(f.service.processOrderByAdmin(ADMIN as any,order._id)).rejects.toBeInstanceOf(BadRequestException);
    expect(f.stock()).toBe(3);
    const order2=await f.create([line(P1),line(P2)]);
    await f.service.processOrderByAdmin(ADMIN as any,order2._id);
    f.failStockProduct=P2;
    await expect(f.service.cancelOrderByAdmin(ADMIN as any,order2._id)).rejects.toBeInstanceOf(BadRequestException);
    expect(f.stock(P1)).toBe(1);expect(f.stock(P2)).toBe(1);
    expect(f.order(order2._id).inventoryState).toBe(InventoryState.RESERVED);
  });
});
