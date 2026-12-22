import { Resolver, Query, Mutation, Args } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/guards/auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { MemberType } from '../../libs/enums/member.enum';
import { AuthMember } from '../auth/decorators/authMember.decorator';
import { ObjectId } from 'mongoose';

import { NotificationService } from './notification.service';
import { DeleteNotificationResult, Notification, Notifications } from '../../libs/dto/notification/notification';
import { CreateNotificationInput, DeleteNotificationInput, NotificationsInquiry } from '../../libs/dto/notification/notification.input';

@Resolver()
export class NotificationResolver {
	constructor(private readonly notificationService: NotificationService) {}

	@Roles(MemberType.ADMIN)
	@UseGuards(RolesGuard)
	@Mutation(() => Notification)
	public async createNotification(
		@Args('input') input: CreateNotificationInput,
		@AuthMember('_id') memberId: ObjectId,
	): Promise<Notification> {
		const finalInput: CreateNotificationInput = {
			...input,
			authorId: memberId as any,
		};
		return this.notificationService.createNotification(finalInput);
	}

	@UseGuards(AuthGuard)
	@Query(() => Notifications)
	public async getNotifications(
		@Args('input') input: NotificationsInquiry,
		@AuthMember('_id') memberId: ObjectId,
	): Promise<Notifications> {
		return this.notificationService.getNotifications(memberId, input);
	}

	@UseGuards(AuthGuard)
	@Mutation(() => Notification)
	public async markNotificationRead(@Args('notificationId') notificationId: string, @AuthMember('_id') memberId: ObjectId) {
		return this.notificationService.markNotificationRead(memberId, notificationId);
	}

	@UseGuards(AuthGuard)
	@Mutation(() => Boolean)
	public async markAllNotificationsRead(@AuthMember('_id') receiverId: ObjectId) {
		await this.notificationService.markAllNotificationsRead(receiverId);
		return true;
	}

	@UseGuards(AuthGuard)
	@Mutation(() => DeleteNotificationResult)
	async deleteNotificationById(
	  @Args('id', { type: () => String }) id: string,
	  @AuthMember('_id') memberId: ObjectId,
	): Promise<DeleteNotificationResult> {
	  return this.notificationService.deleteNotificationById(memberId, { id });
	}
}
