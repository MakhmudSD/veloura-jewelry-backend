import { DemoCampaignSchema, DemoCampaignService } from './demo-campaign';
import { forwardRef, Module } from '@nestjs/common';
import { MemberResolver } from './member.resolver';
import { MemberService } from './member.service';
import { MongooseModule } from '@nestjs/mongoose';
import MemberSchema from '../../schemas/Member.model';
import { AuthModule } from '../auth/auth.module';
import { ViewModule } from '../view/view.module';
import FollowSchema from '../../schemas/Follow.model';
import { LikeModule } from '../like/like.module';
import { ProductModule } from '../product/product.module';
import { NotificationModule } from '../notification/notification.module';

@Module({
	imports: [
		MongooseModule.forFeature([{ name: 'DemoCampaign', schema: DemoCampaignSchema }]),
		MongooseModule.forFeature([{ name: 'Member', schema: MemberSchema }]),
		MongooseModule.forFeature([
			{
				name: 'Follow',
				schema: FollowSchema,
			},
		]),
		AuthModule,
		ViewModule,
		LikeModule,
		NotificationModule,
	],
	providers: [MemberResolver, MemberService, DemoCampaignService],
	exports: [MemberService],
})
export class MemberModule {}
