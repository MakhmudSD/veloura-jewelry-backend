import { BadRequestException, Injectable } from '@nestjs/common';
import { Field, Int, ObjectType } from '@nestjs/graphql';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Model, Schema } from 'mongoose';

@ObjectType()
export class DemoCampaign {
  @Field() code: string;
  @Field() label: string;
  @Field(() => Int) opens: number;
  @Field(() => Int) signins: number;
  expiresAt?: Date;
}

export const DemoCampaignSchema = new Schema({
  code: { type: String, required: true, unique: true },
  label: { type: String, required: true, maxlength: 40 },
  opens: { type: Number, default: 0 },
  signins: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true, expires: 0 },
});

const codePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

@Injectable()
export class DemoCampaignService {
  private minute = 0;
  private opens = 0;
  constructor(@InjectModel('DemoCampaign') private readonly campaigns: Model<DemoCampaign>) {}

  async list(): Promise<DemoCampaign[]> {
    return this.campaigns.find({ expiresAt: { $gt: new Date() } }).sort({ _id: -1 }).limit(100).lean().exec();
  }

  async create(label: string): Promise<DemoCampaign> {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(label)) throw new BadRequestException('Use a short lowercase application label.');
    if (await this.campaigns.countDocuments({ expiresAt: { $gt: new Date() } }) >= 100) {
      throw new BadRequestException('Active demo link limit reached.');
    }
    return this.campaigns.create({ label, code: randomUUID(), expiresAt: new Date(Date.now() + 30 * 86400_000) });
  }

  async record(code: unknown, kind: 'opens' | 'signins'): Promise<boolean> {
    if (typeof code !== 'string' || !codePattern.test(code)) return false;
    if (kind === 'opens') {
      const minute = Math.floor(Date.now() / 60000);
      if (this.minute !== minute) { this.minute = minute; this.opens = 0; }
      if (this.opens++ >= 120) return false;
    }
    try {
      const result = await this.campaigns.updateOne(
        { code, expiresAt: { $gt: new Date() }, [kind]: { $lt: 1000000 } },
        { $inc: { [kind]: 1 } },
      ).exec();
      return result.modifiedCount > 0;
    } catch {
      return false; // Optional telemetry never blocks sign-in.
    }
  }
}
