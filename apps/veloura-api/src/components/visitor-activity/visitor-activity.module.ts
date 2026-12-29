import { Body, Controller, Get, Headers, HttpCode, HttpException, Injectable, Module, Post, UseGuards, Header } from '@nestjs/common';
import { InjectModel, MongooseModule } from '@nestjs/mongoose';
import { Model, Schema } from 'mongoose';
import { createHash } from 'node:crypto';
import { AuthModule } from '../auth/auth.module';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { MemberType } from '../../libs/enums/member.enum';
import { authorizedVisit, hourBucket, MinuteBudget, PER_HOUR, validSecret, Visit } from './visitor-policy';

const MODEL = 'PortfolioVisitHour';
const Event = new Schema({ at: { type: Date, required: true }, route: { type: String, required: true },
  referral: { type: String, required: true }, country: String, network: String, replayDigest: { type: String, required: true } }, { _id: false, strict: 'throw' });
export const VisitorHourSchema = new Schema({ _id: String, expiresAt: { type: Date, required: true }, events: { type: [Event], default: [] } }, { strict: 'throw', versionKey: false });
VisitorHourSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

@Injectable()
export class VisitorActivity {
  private readonly budget = new MinuteBudget();
  constructor(@InjectModel(MODEL) private readonly buckets: Model<any>) {}
  get enabled() { return validSecret(process.env.VISITOR_ACTIVITY_SECRET); }
  async record(body: unknown, sig: unknown, now = Date.now()) {
    if (!authorizedVisit(body, sig, process.env.VISITOR_ACTIVITY_SECRET, now)) throw new HttpException('Unavailable', 404);
    if (!this.budget.accept(now)) throw new HttpException('Rate limited', 429);
    const visit: Visit = body;
    // Use the signed timestamp's hour so a replay that crosses a UTC hour cannot
    // land in a new bucket. Store a digest of the signature, not the usable signature.
    const { id, expiresAt } = hourBucket(visit.timestamp);
    const replayDigest = createHash('sha256').update(sig as string).digest('hex');
    const filter = { _id: id, 'events.replayDigest': { $ne: replayDigest }, ['events.' + (PER_HOUR - 1)]: { $exists: false } };
    const op = { $setOnInsert: { expiresAt }, $push: { events: { at: new Date(now), route: visit.route,
      referral: visit.referral, country: visit.country, network: visit.network, replayDigest } } };
    // Mongo's document-level predicate is atomic: at most 100 accepted appends/hour
    // across replicas, and a replay never appends. A concurrent first upsert, cap or
    // replay can race the deterministic _id insert; retry conditionally without upsert.
    try {
      await this.buckets.updateOne(filter, op, { upsert: true });
    } catch (e) {
      if ((e as {code?:number})?.code !== 11000) throw e;
      await this.buckets.updateOne(filter, op, { upsert: false });
    }
  }
  async latest(now = Date.now()) {
    const events = await this.buckets.aggregate([
      { $match: { expiresAt: { $gt: new Date(now) } } }, { $sort: { _id: -1 } }, { $limit: 169 },
      { $unwind: '$events' }, { $sort: { 'events.at': -1 } }, { $limit: 100 },
      { $project: { _id: 0, at: '$events.at', route: '$events.route', referral: '$events.referral',
        country: '$events.country', network: '$events.network' } },
    ]);
    return { enabled: this.enabled, events };
  }
}

@Controller('visitor-activity')
export class VisitorActivityController {
  constructor(private readonly activity: VisitorActivity) {}
  @Post('record')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async record(@Body() body: unknown, @Headers('x-visitor-signature') sig: unknown) {
    await this.activity.record(body, sig);
  }
  @Get('admin')
  @Roles(MemberType.ADMIN)
  @UseGuards(RolesGuard)
  @Header('Cache-Control', 'no-store')
  async latest() { return this.activity.latest(); }
}

@Module({
  imports: [AuthModule, MongooseModule.forFeature([{ name: MODEL, schema: VisitorHourSchema }])],
  providers: [VisitorActivity],
  controllers: [VisitorActivityController],
})
export class VisitorActivityModule {}
