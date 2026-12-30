import { Body, Controller, Get, Headers, HttpCode, HttpException, Injectable, Module, Post, UseGuards, Header } from '@nestjs/common';
import { InjectModel, MongooseModule } from '@nestjs/mongoose';
import { Model, Schema } from 'mongoose';
import { createHash } from 'node:crypto';
import { AuthModule } from '../auth/auth.module';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { MemberType } from '../../libs/enums/member.enum';
import { authorizedVisit, dayBucket, MinuteBudget, PER_DAY, PER_HOUR, PER_MINUTE, validSecret, Visit, authorizedProbe } from './visitor-policy';

const MODEL = 'PortfolioVisitDay';
const Event = new Schema({ at: { type: Date, required: true }, route: { type: String, required: true },
  referral: { type: String, required: true }, country: String, network: String, replayDigest: { type: String, required: true } }, { _id: false, strict: 'throw' });
export const VisitorDaySchema = new Schema({ _id: String, expiresAt: { type: Date, required: true }, minutes: {type: Map, of:Number}, hours: {type: Map, of:Number}, events: { type: [Event], default: [] } }, { strict: 'throw', versionKey: false, autoCreate: false, autoIndex: false });
VisitorDaySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

@Injectable()
export class VisitorActivity {
  private readonly budget = new MinuteBudget();
  constructor(@InjectModel(MODEL) private readonly buckets: Model<any>) {}
  private indexReady?: Promise<unknown>;
  get enabled() { return process.env.VISITOR_ACTIVITY_ENABLED === 'true' && validSecret(process.env.VISITOR_ACTIVITY_SECRET); }
  // Mongoose registration is read-only while disabled. Build TTL lazily only for
  // an authorized enabled write; fail closed rather than retain unbounded data.
  private async ensureIndex() {
    if (!this.indexReady) {
      this.indexReady = this.buckets.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
        .catch(e => { this.indexReady = undefined; throw e; });
    }
    await this.indexReady;
  }
  verifyRelay(time: unknown, sig: unknown, now = Date.now()) {
    if (!validSecret(process.env.VISITOR_ACTIVITY_SECRET)) throw new HttpException('Not configured', 409);
    if (!authorizedProbe(time, sig, process.env.VISITOR_ACTIVITY_SECRET, now)) throw new HttpException('Verification failed', 422);
  }
  async record(body: unknown, sig: unknown, now = Date.now()) {
    if (!this.enabled || !authorizedVisit(body, sig, process.env.VISITOR_ACTIVITY_SECRET, now)) throw new HttpException('Unavailable', 404);
    if (!this.budget.accept(now)) throw new HttpException('Rate limited', 429);
    await this.ensureIndex();
    const visit: Visit = body;
    // Use the signed timestamp's day so a replay that crosses a UTC day cannot
    // land in a new bucket. Store a digest of the signature, not the usable signature.
    const { id, expiresAt, minutePath, hourPath } = dayBucket(visit.timestamp);
    const replayDigest = createHash('sha256').update(sig as string).digest('hex');
    const below = (path:string,limit:number) => ({ $or: [{ [path]: { $exists:false } }, { [path]: { $lt:limit } }] });
    const filter = { _id: id, 'events.replayDigest': { $ne: replayDigest },
      ['events.' + (PER_DAY - 1)]: { $exists: false },
      $and: [below(minutePath,PER_MINUTE),below(hourPath,PER_HOUR)] };
    const op = { $setOnInsert: { expiresAt }, $inc:{[minutePath]:1,[hourPath]:1}, $push: { events: { at: new Date(Math.floor(now / 60_000) * 60_000), route: visit.route,
      referral: visit.referral, country: visit.country, network: visit.network, replayDigest } } };
    // Mongo's document-level predicate is atomic: at most 20/min, 100/hour and 500/day
    // accepted appends across replicas, and a replay never appends. A concurrent first upsert, cap or
    // replay can race the deterministic _id insert; retry conditionally without upsert.
    try {
      await this.buckets.updateOne(filter, op, { upsert: true });
    } catch (e) {
      if ((e as {code?:number})?.code !== 11000) throw e;
      await this.buckets.updateOne(filter, op, { upsert: false });
    }
  }
  async latest(now = Date.now()) {
    if (!this.enabled) return { enabled: false, events: [] };
    const events = await this.buckets.aggregate([
      { $match: { expiresAt: { $gt: new Date(now) } } }, { $sort: { _id: -1 } }, { $limit: 8 },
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
  @Get('admin/relay')
  @Roles(MemberType.ADMIN)
  @UseGuards(RolesGuard)
  @Header('Cache-Control', 'no-store')
  @HttpCode(204)
  verifyRelay(@Headers('x-visitor-probe-time') time: unknown, @Headers('x-visitor-signature') sig: unknown) {
    this.activity.verifyRelay(time, sig);
  }
  @Get('admin')
  @Roles(MemberType.ADMIN)
  @UseGuards(RolesGuard)
  @Header('Cache-Control', 'no-store')
  async latest() { return this.activity.latest(); }
}

@Module({
  imports: [AuthModule, MongooseModule.forFeature([{ name: MODEL, schema: VisitorDaySchema }])],
  providers: [VisitorActivity],
  controllers: [VisitorActivityController],
})
export class VisitorActivityModule {}
