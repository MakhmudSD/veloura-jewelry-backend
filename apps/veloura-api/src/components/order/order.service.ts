import { BadRequestException, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, ObjectId } from 'mongoose';
import { validateCart, validateCartAgainstProducts } from './order-integrity';
import { ProductStatus } from '../../libs/enums/product.enum';
import { Order } from '../../libs/dto/orders/order';
import { OrderInquiry, OrderItem, OrderItemInput } from '../../libs/dto/orders/order.input.';
import { MemberService } from '../member/member.service';
import { Member } from '../../libs/dto/member/member';
import { shapeIntoMongoObjectId } from '../../libs/config';
import { Message } from '../../libs/enums/common.enum';
import { OrderUpdateInput } from '../../libs/dto/orders/order.update.';
import { OrderStatus } from '../../libs/enums/orders.enum';
import { Product } from '../../libs/dto/product/product';
import { NotificationService } from '../notification/notification.service';
import { NotificationGroup, NotificationType } from '../../libs/enums/notification.enum';
import { ProductService } from '../product/product.service';

@Injectable()
export class OrderService {
	constructor(
		@InjectModel('Order') private readonly orderModel: Model<Order>,
		@InjectModel('Product') private readonly productModel: Model<Product>,
		@InjectModel('OrderItem') private readonly orderItemModel: Model<OrderItem>,
		@InjectModel('Member') private readonly memberModel: Model<Member>,
		private readonly memberService: MemberService,
		private readonly notificationService: NotificationService,
		private readonly productService: ProductService,
	) {}

	async createOrder(memberId: ObjectId, input: OrderItemInput[]): Promise<Order> {
    const ids = validateCart(input);
    const products = await this.productModel.find({
      _id: { $in: ids }, productStatus: ProductStatus.AVAILABLE,
    }).populate('memberId', 'memberNick').lean().exec();
    const { amount, delivery, items } = validateCartAgainstProducts(input, products);

    // All existence, price and quantity checks precede the first write.
    // Build item snapshots from the same server-side product read as the total.
    let order: Order;
    try {
      order = await this.orderModel.create({
        orderTotal: amount + delivery, orderDelivery: delivery, memberId,
      });
      await this.orderItemModel.insertMany(items.map(item => ({ ...item, orderId: order._id })));
    } catch {
      // We cannot promise atomic multi-document writes in all deployments. A
      // failed item write triggers scoped best-effort cleanup of this new order only.
      if (order!) {
        try {
          await this.orderItemModel.deleteMany({ orderId: order._id });
          await this.orderModel.deleteOne({ _id: order._id, memberId });
        } catch {
          console.error('Order item rollback failed');
        }
      }
      throw new InternalServerErrorException('Create failed.');
    }

    // An ancillary notification failure must not tell the buyer to retry an
    // order whose writes already succeeded. No automatic retries.
    try {
      const buyer = await this.memberModel.findById(memberId).select('memberNick').lean();
      const distinctSellers = [...new Set(items.map(item => String(item.productData.memberId)).filter(id => /^[a-fA-F0-9]{24}$/.test(id) && id !== String(memberId)))];
      const sellers = distinctSellers.length
        ? await this.memberModel.find({ _id: { $in: distinctSellers } }, { _id: 1 }).lean() : [];
      const sellerIds = sellers.map(seller => seller._id);
      for (const sellerId of sellerIds) {
        await this.notificationService.notify({
          receiverId: sellerId as any, authorId: memberId,
          type: NotificationType.ORDER, group: NotificationGroup.PRODUCT,
          title: 'New order', desc: `${buyer?.memberNick || 'A customer'} placed an order.`,
          refId: order._id,
        });
      }
      if (sellerIds.length) {
        await this.notificationService.notify({
          receiverId: memberId, authorId: sellerIds[0] as any,
          type: NotificationType.ORDER, group: NotificationGroup.PRODUCT,
          title: 'Order created', desc: 'Your order has been created.', refId: order._id,
        });
      }
    } catch {
      console.error('Order created; notification delivery failed');
    }
    return order;
  }

	async getMyOrders(memberId: ObjectId, inquiry: OrderInquiry): Promise<Order[]> {
		if (!memberId) {
			throw new Error('Invalid memberId');
		}

		if (!Number.isInteger(inquiry.page) || inquiry.page < 1 || inquiry.page > 10000
      || !Number.isInteger(inquiry.limit) || inquiry.limit < 1 || inquiry.limit > 100) {
      throw new BadRequestException('Invalid order pagination');
    }
    const { page, limit } = inquiry;

		const result = await this.orderModel
			.aggregate([
				{ $match: { memberId } },
				{ $sort: { updatedAt: -1 } },
				{ $skip: (page - 1) * limit },
				{ $limit: limit },

				{
					$lookup: {
						from: 'orderItems',
						localField: '_id',
						foreignField: 'orderId',
						as: 'orderItems',
					},
				},
				{ $unwind: { path: '$orderItems', preserveNullAndEmptyArrays: true } },

				{ $match: { 'orderItems._id': { $exists: true, $ne: null } } },

				{
					$lookup: {
						from: 'products',
						localField: 'orderItems.productId',
						foreignField: '_id',
						as: 'productData',
					},
				},
				{ $unwind: { path: '$productData', preserveNullAndEmptyArrays: true } },

				{ $addFields: { 'orderItems.productData': '$productData' } },

				{
					$group: {
						_id: '$_id',
						orderTotal: { $first: '$orderTotal' },
						orderDelivery: { $first: '$orderDelivery' },
						orderStatus: { $first: '$orderStatus' },
						memberId: { $first: '$memberId' },
						createdAt: { $first: '$createdAt' },
						updatedAt: { $first: '$updatedAt' },
						orderItems: { $push: '$orderItems' },
					},
				},

				{ $sort: { updatedAt: -1 } },
			])
			.exec();

		return result ?? [];
	}

  public async updateOrder(memberId: ObjectId, input: OrderUpdateInput): Promise<Order> {
    if (!memberId || !/^[a-fA-F0-9]{24}$/.test(input.orderId)) throw new BadRequestException('Invalid order');
    // Buyer actions may cancel or remove completed/cancelled orders, never self-award
    // process/finish status or points. Eligibility and ownership are one atomic filter.
    const allowedPrevious = input.orderStatus === OrderStatus.CANCEL
      ? [OrderStatus.PAUSE, OrderStatus.PROCESS]
      : input.orderStatus === OrderStatus.DELETE
        ? [OrderStatus.FINISH, OrderStatus.CANCEL] : null;
    if (!allowedPrevious) throw new BadRequestException('Order status cannot be set by the buyer');
    const updated = await this.orderModel.findOneAndUpdate({
      memberId: shapeIntoMongoObjectId(memberId),
      _id: shapeIntoMongoObjectId(input.orderId),
      orderStatus: { $in: allowedPrevious },
    }, { orderStatus: input.orderStatus }, { new: true }).exec();
    if (!updated) throw new NotFoundException('Order not found or update not allowed');
    return updated as Order;
  }
}
