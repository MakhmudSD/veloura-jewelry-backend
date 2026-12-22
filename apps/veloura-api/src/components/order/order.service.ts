import { BadRequestException, HttpException, HttpStatus, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, ObjectId, Types } from 'mongoose';
import { validateCart, validateCartAgainstProducts } from './order-integrity';
import { orderAttemptKey, orderRequestIdentity } from './order-idempotency';
import { OrderAttemptRecord, OrderAttemptResolution, OrderAttemptStatus } from '../../libs/dto/orders/order-attempt';
import { runOrderTransaction } from './order-transaction';
import { ProductStatus } from '../../libs/enums/product.enum';
import { Order } from '../../libs/dto/orders/order';
import { AdminOrderInquiry, OrderInquiry, OrderItem, OrderItemInput } from '../../libs/dto/orders/order.input.';
import { MemberService } from '../member/member.service';
import { Member } from '../../libs/dto/member/member';
import { OrderUpdateInput } from '../../libs/dto/orders/order.update.';
import { InventoryState, OrderStatus } from '../../libs/enums/orders.enum';
import { Product } from '../../libs/dto/product/product';
import { NotificationService } from '../notification/notification.service';
import { NotificationGroup, NotificationType } from '../../libs/enums/notification.enum';
import { ProductService } from '../product/product.service';

type StoredOrder = Order & {
  inventoryState?: InventoryState;
  requestFingerprint?: string;
};
const MAX_INT = 2147483647;

@Injectable()
export class OrderService {
  private abandonWindow = 0;
  private abandonCount = 0;
  private readonly abandonByBuyer = new Map<string,number>();

  private boundAbandonRequests(buyer:string) {
    // Small, process-local burst guard. No external limiter or persistent
    // identity storage. Rate rejection leaves the previous attempt unresolved.
    const now=Math.floor(Date.now()/60000);
    if(now!==this.abandonWindow){
      this.abandonWindow=now;this.abandonCount=0;this.abandonByBuyer.clear();
    }
    const count=this.abandonByBuyer.get(buyer)??0;
    if(this.abandonCount>=30 || count>=5) throw new HttpException('Too many order recovery requests; retry later',HttpStatus.TOO_MANY_REQUESTS);
    this.abandonCount++;this.abandonByBuyer.set(buyer,count+1);
  }

  constructor(
    @InjectModel('Order') private readonly orderModel: Model<StoredOrder>,
    @InjectModel('Product') private readonly productModel: Model<Product>,
    @InjectModel('OrderItem') private readonly orderItemModel: Model<OrderItem>,
    @InjectModel('Member') private readonly memberModel: Model<Member>,
    private readonly memberService: MemberService,
    private readonly notificationService: NotificationService,
    private readonly productService: ProductService,
    @InjectModel('OrderAttempt') private readonly attemptModel: Model<OrderAttemptRecord>,
  ) {}

  private validId(id: unknown): Types.ObjectId {
    if (!/^[a-fA-F0-9]{24}$/.test(String(id))) throw new BadRequestException('Invalid order or member ID');
    return new Types.ObjectId(String(id));
  }

  private pageBounds(inquiry: {page:number;limit:number}) {
    if (!Number.isInteger(inquiry.page) || inquiry.page < 1 || inquiry.page > 10000
      || !Number.isInteger(inquiry.limit) || inquiry.limit < 1 || inquiry.limit > 100) {
      throw new BadRequestException('Invalid order pagination');
    }
  }

  private async loadProducts(ids: string[], session: ClientSession) {
    return this.productModel.find({ _id: { $in: ids }, productStatus: ProductStatus.AVAILABLE })
      .session(session).populate('memberId','memberNick').lean().exec();
  }

  private async transaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    try { return await runOrderTransaction(this.orderModel.db, work); }
    catch (error) {
      if (error instanceof HttpException) throw error;
      // Never expose DB error/credentials or claim rollback after an ambiguous
      // commit. Safe retry is based on the persisted state/request identity.
      throw new InternalServerErrorException('Order operation could not be confirmed');
    }
  }

  private matchingReplay(existing: StoredOrder, fingerprint: string): Order {
    if (existing.requestFingerprint !== fingerprint) throw new BadRequestException('Order request ID already used for a different cart');
    return existing;
  }

  async createOrder(memberId: ObjectId, input: OrderItemInput[], requestId?: string | null): Promise<Order> {
    const buyer = this.validId(memberId);
    const ids = validateCart(input);
    const identity = orderRequestIdentity(String(buyer), requestId, input);
    let saved: { order: Order; created: boolean; items: ReturnType<typeof validateCartAgainstProducts>['items'] };
    try {
      saved = await runOrderTransaction(this.orderModel.db, async session => {
        if (identity) {
          const existing = await this.orderModel.findOne({ _id:identity.id, memberId:buyer }).session(session).exec();
          if (existing) return { order:this.matchingReplay(existing, identity.fingerprint), created:false, items:[] };
          const attempt = await this.attemptModel.findById(identity.ledgerId).session(session).exec();
          if (attempt?.status === OrderAttemptStatus.ABANDONED) throw new BadRequestException('Order request was abandoned');
          if (attempt) throw new InternalServerErrorException('Order creation could not be confirmed');
          // Both create and explicit abandon insert the same unique ledger id.
          // The committed marker and order become visible atomically.
          await this.attemptModel.create([{_id:identity.ledgerId,status:OrderAttemptStatus.COMMITTED}], {session});
        }
        const products = await this.loadProducts(ids, session);
        const { amount, delivery, items } = validateCartAgainstProducts(input, products);
        const [order] = await this.orderModel.create([{
          ...(identity ? { _id:identity.id, requestFingerprint:identity.fingerprint } : {}),
          orderTotal:amount+delivery, orderDelivery:delivery, memberId:buyer,
          orderStatus:OrderStatus.PAUSE, inventoryState:InventoryState.NONE,
        }], { session });
        await this.orderItemModel.insertMany(items.map(item => ({...item,orderId:order._id})), { session, ordered:true });
        return {order, created:true, items};
      });
    } catch(error) {
      if (error instanceof HttpException) throw error;
      // Concurrent retries of the same key can collide on Mongo's existing _id
      // index, or a commit acknowledgement can be lost. Read the exact buyer-
      // scoped committed record once; never issue another create automatically.
      if (identity) {
        try {
          const existing = await this.orderModel.findOne({_id:identity.id,memberId:buyer}).readConcern('majority').exec();
          if (existing) return this.matchingReplay(existing,identity.fingerprint);
          const attempt = await this.attemptModel.findById(identity.ledgerId).readConcern('majority').exec();
          if (attempt?.status === OrderAttemptStatus.ABANDONED) throw new BadRequestException('Order request was abandoned');
        } catch (reconcileError) {
          if (reconcileError instanceof HttpException) throw reconcileError;
        }
      }
      throw new InternalServerErrorException('Order creation could not be confirmed');
    }
    if (!saved.created) return saved.order;
    // Notification side effects happen only after confirmed creation, outside
    // the transaction. A failure never converts a saved request into a retry.
    try {
      const buyerDoc = await this.memberModel.findById(buyer).select('memberNick').lean();
      const distinctSellers = [...new Set(saved.items.map(item=>String(item.productData.memberId))
        .filter(id=>/^[a-fA-F0-9]{24}$/.test(id) && id!==String(buyer)))];
      const sellers = distinctSellers.length
        ? await this.memberModel.find({_id:{$in:distinctSellers}},{_id:1}).lean() : [];
      for (const seller of sellers) {
        await this.notificationService.notify({
          receiverId:seller._id as any, authorId:buyer as any, type:NotificationType.ORDER,
          group:NotificationGroup.PRODUCT, title:'New order request',
          desc:`${buyerDoc?.memberNick || 'A customer'} placed an order request.`, refId:saved.order._id,
        });
      }
      if (sellers.length) await this.notificationService.notify({
        receiverId:buyer as any, authorId:sellers[0]._id as any, type:NotificationType.ORDER,
        group:NotificationGroup.PRODUCT, title:'Order request created',
        desc:'Your unpaid order request was created.', refId:saved.order._id,
      });
    } catch { console.error('Order created; notification delivery failed'); }
    return saved.order;
  }

  async abandonOrderAttempt(memberId: ObjectId, requestId: string): Promise<OrderAttemptResolution> {
    const buyer=this.validId(memberId), identity=orderAttemptKey(String(buyer),requestId);
    this.boundAbandonRequests(String(buyer));
    try {
      return await runOrderTransaction(this.orderModel.db,async session=>{
        const order=await this.orderModel.findOne({_id:identity.id,memberId:buyer}).session(session).exec();
        if (order) return {status:OrderAttemptStatus.COMMITTED,order};
        const attempt=await this.attemptModel.findById(identity.ledgerId).session(session).exec();
        if (attempt?.status===OrderAttemptStatus.ABANDONED) return {status:OrderAttemptStatus.ABANDONED};
        if (attempt) throw new InternalServerErrorException('Order attempt could not be resolved');
        await this.attemptModel.create([{_id:identity.ledgerId,status:OrderAttemptStatus.ABANDONED}],{session});
        return {status:OrderAttemptStatus.ABANDONED};
      });
    } catch {
      // A concurrent winner or lost acknowledgement is resolved only by
      // a majority-committed order or permanent abandonment, never absence.
      try {
        const order=await this.orderModel.findOne({_id:identity.id,memberId:buyer}).readConcern('majority').exec();
        if(order)return {status:OrderAttemptStatus.COMMITTED,order};
        const attempt=await this.attemptModel.findById(identity.ledgerId).readConcern('majority').exec();
        if(attempt?.status===OrderAttemptStatus.ABANDONED)return {status:OrderAttemptStatus.ABANDONED};
      } catch { /* fail closed */ }
      throw new InternalServerErrorException('Order attempt could not be resolved; retry the same request');
    }
  }

  async getMyOrders(memberId: ObjectId, inquiry: OrderInquiry): Promise<Order[]> {
    const buyer=this.validId(memberId); this.pageBounds(inquiry);
    const {page,limit}=inquiry;
    // Legacy UI passes a single status placeholder and filters returned states.
    // Preserve that contract; stored snapshots override live catalog display fields.
    return await this.orderModel.aggregate([
      {$match:{memberId:buyer}}, {$sort:{updatedAt:-1}}, {$skip:(page-1)*limit}, {$limit:limit},
      {$lookup:{from:'orderItems',localField:'_id',foreignField:'orderId',as:'orderItems'}},
      {$unwind:{path:'$orderItems',preserveNullAndEmptyArrays:true}},
      {$match:{'orderItems._id':{$exists:true,$ne:null}}},
      {$lookup:{from:'products',localField:'orderItems.productId',foreignField:'_id',as:'productData'}},
      {$unwind:{path:'$productData',preserveNullAndEmptyArrays:true}},
      {$addFields:{'orderItems.productData':{$cond:[
        {$or:[
          {$ne:[{$ifNull:['$productData',null]},null]},
          {$ne:[{$ifNull:['$orderItems.productData',null]},null]},
        ]},
        {$mergeObjects:['$productData','$orderItems.productData']},null,
      ]}}},
      {$group:{
        _id:'$_id', orderTotal:{$first:'$orderTotal'}, orderDelivery:{$first:'$orderDelivery'},
        orderStatus:{$first:'$orderStatus'}, inventoryState:{$first:'$inventoryState'}, memberId:{$first:'$memberId'}, createdAt:{$first:'$createdAt'},
        updatedAt:{$first:'$updatedAt'}, orderItems:{$push:'$orderItems'},
      }},
      {$sort:{updatedAt:-1}},
    ]).exec();
  }

  async getOrdersByAdmin(inquiry:AdminOrderInquiry):Promise<Order[]> {
    this.pageBounds(inquiry);
    const filter = inquiry.orderStatus ? {orderStatus:inquiry.orderStatus} : {};
    return this.orderModel.find(filter).sort({updatedAt:-1}).skip((inquiry.page-1)*inquiry.limit).limit(inquiry.limit).lean().exec();
  }

  async getOrderByAdmin(orderId:string):Promise<Order> {
    const id=this.validId(orderId);
    const order=await this.orderModel.findById(id).lean().exec();
    if (!order) throw new NotFoundException('Order not found');
    const lines=await this.orderItemModel.find({orderId:id}).limit(51).lean().exec();
    if (lines.length>50) throw new BadRequestException('Legacy order exceeds supported cart size');
    return {...order,orderItems:lines};
  }

  private async loadLines(id:Types.ObjectId,session:ClientSession) {
    const lines=await this.orderItemModel.find({orderId:id}).session(session).limit(51).lean().exec();
    const input=lines.map(line=>({productId:line.productId,itemQuantity:line.itemQuantity,itemPrice:line.itemPrice}));
    const ids=validateCart(input);
    return {input,ids};
  }

  async processOrderByAdmin(adminId:ObjectId,orderId:string):Promise<Order> {
    const actor=this.validId(adminId), id=this.validId(orderId);
    return this.transaction(async session=>{
      const order=await this.orderModel.findById(id).session(session).exec();
      if (!order) throw new NotFoundException('Order not found');
      if (order.orderStatus===OrderStatus.PROCESS && order.inventoryState===InventoryState.RESERVED) return order;
      // Legacy PROCESS/FINISH have no trustworthy reservation marker; never
      // assume they were paid or reserve/restock inventory retroactively.
      if (order.orderStatus!==OrderStatus.PAUSE || (order.inventoryState!=null && order.inventoryState!==InventoryState.NONE)) {
        throw new BadRequestException('Order is not eligible for inventory reservation');
      }
      const {input,ids}=await this.loadLines(id,session);
      const checked=validateCartAgainstProducts(input,await this.loadProducts(ids,session));
      if (order.orderTotal!==checked.amount+checked.delivery || order.orderDelivery!==checked.delivery) {
        throw new BadRequestException('Order totals changed or cannot be verified');
      }
      for (const line of checked.items) {
        const result=await this.productModel.updateOne({
          _id:line.productId, productStatus:ProductStatus.AVAILABLE, productPrice:line.itemPrice,
          productStock:{$gte:line.itemQuantity},
        },{$inc:{productStock:-line.itemQuantity}},{session}).exec();
        if (result.modifiedCount!==1) throw new BadRequestException('Product is no longer available in requested quantity');
      }
      const updated=await this.orderModel.findOneAndUpdate({
        _id:id, orderStatus:OrderStatus.PAUSE, inventoryState:{$in:[InventoryState.NONE,null]},
      },{$set:{orderStatus:OrderStatus.PROCESS,inventoryState:InventoryState.RESERVED,processedBy:actor,processedAt:new Date()}},{session,new:true}).exec();
      if (!updated) throw new BadRequestException('Order is no longer eligible for reservation');
      return updated;
    });
  }

  async finishOrderByAdmin(adminId:ObjectId,orderId:string):Promise<Order> {
    const actor=this.validId(adminId), id=this.validId(orderId);
    // A single document transition consumes an already committed reservation;
    // there is no stock write and never any payment/point award.
    const updated=await this.orderModel.findOneAndUpdate({
      _id:id,orderStatus:OrderStatus.PROCESS,inventoryState:InventoryState.RESERVED,
    },{$set:{orderStatus:OrderStatus.FINISH,inventoryState:InventoryState.CONSUMED,completedBy:actor,completedAt:new Date()}},{new:true}).exec();
    if (updated) return updated;
    const existing=await this.orderModel.findById(id).exec();
    if (existing?.orderStatus===OrderStatus.FINISH && existing.inventoryState===InventoryState.CONSUMED) return existing;
    throw new BadRequestException('Order has no verified reservation to complete');
  }

  private async cancel(actor:Types.ObjectId,id:Types.ObjectId,buyerOnly:boolean):Promise<Order> {
    return this.transaction(async session=>{
      const scope={_id:id,...(buyerOnly?{memberId:actor}:{})};
      const order=await this.orderModel.findOne(scope).session(session).exec();
      if (!order) throw new NotFoundException('Order not found or update not allowed');
      if (order.orderStatus===OrderStatus.CANCEL && order.inventoryState!==InventoryState.RESERVED) return order;
      if (![OrderStatus.PAUSE,OrderStatus.PROCESS].includes(order.orderStatus)
        || (order.inventoryState!=null && ![InventoryState.NONE,InventoryState.RESERVED].includes(order.inventoryState))
        || (order.inventoryState===InventoryState.RESERVED && order.orderStatus!==OrderStatus.PROCESS)) {
        throw new BadRequestException('Order cannot be cancelled');
      }
      const reserved=order.inventoryState===InventoryState.RESERVED;
      if (reserved) {
        const {input}=await this.loadLines(id,session);
        for (const line of input) {
          const result=await this.productModel.updateOne({
            _id:line.productId,productStock:{$gte:0,$lte:MAX_INT-line.itemQuantity},
          },{$inc:{productStock:line.itemQuantity}},{session}).exec();
          if (result.modifiedCount!==1) throw new BadRequestException('Inventory release requires administrator review');
        }
      }
      const updated=await this.orderModel.findOneAndUpdate({
        ...scope,orderStatus:order.orderStatus,
        inventoryState:reserved?InventoryState.RESERVED:{$in:[InventoryState.NONE,null]},
      },{$set:{orderStatus:OrderStatus.CANCEL,inventoryState:reserved?InventoryState.RELEASED:InventoryState.NONE,cancelledBy:actor,cancelledAt:new Date()}},{session,new:true}).exec();
      if (!updated) throw new BadRequestException('Order cannot be cancelled');
      return updated;
    });
  }

  async cancelOrderByAdmin(adminId:ObjectId,orderId:string):Promise<Order> {
    return this.cancel(this.validId(adminId),this.validId(orderId),false);
  }

  async updateOrder(memberId:ObjectId,input:OrderUpdateInput):Promise<Order> {
    const buyer=this.validId(memberId), id=this.validId(input.orderId);
    if (input.orderStatus===OrderStatus.CANCEL) return this.cancel(buyer,id,true);
    if (input.orderStatus!==OrderStatus.DELETE) throw new BadRequestException('Order status cannot be set by the buyer');
    const scope={_id:id,memberId:buyer};
    const updated=await this.orderModel.findOneAndUpdate({
      ...scope,orderStatus:{$in:[OrderStatus.FINISH,OrderStatus.CANCEL]},inventoryState:{$ne:InventoryState.RESERVED},
    },{$set:{orderStatus:OrderStatus.DELETE}},{new:true}).exec();
    if (updated) return updated;
    const existing=await this.orderModel.findOne(scope).exec();
    if(existing?.orderStatus===OrderStatus.DELETE && existing.inventoryState!==InventoryState.RESERVED) return existing;
    throw new NotFoundException('Order not found or update not allowed');
  }
}
