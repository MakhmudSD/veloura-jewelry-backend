import { Resolver, Query, Mutation, Args } from '@nestjs/graphql';
import { OrderService } from './order.service';
import { UseGuards } from '@nestjs/common';
import { Order } from '../../libs/dto/orders/order';
import { OrderAttemptResolution } from '../../libs/dto/orders/order-attempt';
import { AuthMember } from '../auth/decorators/authMember.decorator';
import { ObjectId } from 'mongoose';
import { OrderUpdateInput } from '../../libs/dto/orders/order.update.';
import { AdminOrderInquiry, OrderInquiry, OrderItemInput } from '../../libs/dto/orders/order.input.';
import { RolesGuard } from '../auth/guards/roles.guard';
import { MemberType } from '../../libs/enums/member.enum';
import { Roles } from '../auth/decorators/roles.decorator';

@Resolver(() => Order)
export class OrderResolver {
	constructor(private readonly orderService: OrderService) {}

	@Mutation(() => Order)
	@Roles(MemberType.USER)
	@UseGuards(RolesGuard)
	public async createOrder(
		@Args('input', { type: () => [OrderItemInput] }) input: OrderItemInput[],
		@AuthMember('_id') memberId: ObjectId,
    @Args('requestId', { type: () => String, nullable: true }) requestId?: string,
	): Promise<Order> {
		return this.orderService.createOrder(memberId, input, requestId);
	}

    @Mutation(() => OrderAttemptResolution)
    @Roles(MemberType.USER)
    @UseGuards(RolesGuard)
    abandonOrderAttempt(@Args('requestId', {type:()=>String}) requestId: string,
      @AuthMember('_id') memberId: ObjectId): Promise<OrderAttemptResolution> {
      return this.orderService.abandonOrderAttempt(memberId, requestId);
    }

	@Query(() => [Order])
	@Roles(MemberType.USER)
	@UseGuards(RolesGuard)
	public async getMyOrders(
		@Args('input') input: OrderInquiry,
		@AuthMember('_id') memberId: ObjectId,
	): Promise<Order[]> {
		return this.orderService.getMyOrders(memberId, input);
	}

	@Mutation(() => Order)
	@Roles(MemberType.USER)
	@UseGuards(RolesGuard)
	public async updateOrder(
		@Args('input') input: OrderUpdateInput,
		@AuthMember('_id') memberId: ObjectId,
	): Promise<Order> {
		return this.orderService.updateOrder(memberId, input);
	}

  // Multi-seller orders are administered centrally; a STORE cannot act on
  // another seller's items or on the whole cross-seller order.
  @Query(() => [Order])
  @Roles(MemberType.ADMIN)
  @UseGuards(RolesGuard)
  getOrdersByAdmin(@Args('input') input: AdminOrderInquiry): Promise<Order[]> {
    return this.orderService.getOrdersByAdmin(input);
  }

  @Query(() => Order)
  @Roles(MemberType.ADMIN)
  @UseGuards(RolesGuard)
  getOrderByAdmin(@Args('orderId') orderId: string): Promise<Order> {
    return this.orderService.getOrderByAdmin(orderId);
  }

  @Mutation(() => Order)
  @Roles(MemberType.ADMIN)
  @UseGuards(RolesGuard)
  processOrderByAdmin(@Args('orderId') orderId: string, @AuthMember('_id') adminId: ObjectId): Promise<Order> {
    return this.orderService.processOrderByAdmin(adminId, orderId);
  }

  @Mutation(() => Order)
  @Roles(MemberType.ADMIN)
  @UseGuards(RolesGuard)
  finishOrderByAdmin(@Args('orderId') orderId: string, @AuthMember('_id') adminId: ObjectId): Promise<Order> {
    return this.orderService.finishOrderByAdmin(adminId, orderId);
  }

  @Mutation(() => Order)
  @Roles(MemberType.ADMIN)
  @UseGuards(RolesGuard)
  cancelOrderByAdmin(@Args('orderId') orderId: string, @AuthMember('_id') adminId: ObjectId): Promise<Order> {
    return this.orderService.cancelOrderByAdmin(adminId, orderId);
  }
}
