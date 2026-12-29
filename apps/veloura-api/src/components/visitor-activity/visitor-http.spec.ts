import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import * as request from 'supertest';
import { visitorRecordGate } from './visitor-record-gate';
import { AuthService } from '../auth/auth.service';
import { MemberType } from '../../libs/enums/member.enum';
import { VisitorActivity, VisitorActivityController } from './visitor-activity.module';
import { signature, PER_DAY, PER_HOUR, PER_MINUTE } from './visitor-policy';
const key='synthetic-visitor-test-secret-010101010101';
const updateOne=jest.fn().mockResolvedValue({modifiedCount:1});
const aggregate=jest.fn().mockResolvedValue([]);
const verifyToken=jest.fn(async (token:string)=>{
  if (token==='admin') return {memberType:MemberType.ADMIN};
  if (token==='user') return {memberType:MemberType.USER};
  if (token==='store') return {memberType:MemberType.STORE};
  throw new UnauthorizedException();
});
describe('Visitor activity HTTP boundary',()=>{
  let app:INestApplication;
  const original=process.env.VISITOR_ACTIVITY_SECRET;
  beforeAll(async()=>{
    process.env.VISITOR_ACTIVITY_SECRET=key;
    const module=await Test.createTestingModule({
      controllers:[VisitorActivityController],
      providers:[VisitorActivity,{provide:AuthService,useValue:{verifyToken}},
        {provide:getModelToken('PortfolioVisitDay'),useValue:{updateOne,aggregate}}],
    }).compile();
    app=module.createNestApplication();
    app.use('/visitor-activity/record',visitorRecordGate);
    await app.init();
  });
  afterAll(async()=>{await app?.close(); if(original===undefined) delete process.env.VISITOR_ACTIVITY_SECRET; else process.env.VISITOR_ACTIVITY_SECRET=original;});
  it('requires verified current admin and never queries for unauthorized requests',async()=>{
    for(const [token,status] of [['',401],['wrong',401],['user',403],['store',403]] as const){
      const req=request(app.getHttpServer()).get('/visitor-activity/admin');
      if(token)req.set('Authorization','Bearer '+token);
      await req.expect(status);
    }
    expect(aggregate).not.toHaveBeenCalled();
    await request(app.getHttpServer()).get('/visitor-activity/admin').set('Authorization','Bearer admin').expect(200).expect('Cache-Control','no-store');
    expect(aggregate).toHaveBeenCalledTimes(1);
  });
  it('never accepts unsigned, oversize, tampered or extra field writes',async()=>{
    const v={route:'home',referral:'direct-or-hidden',country:null,network:null,timestamp:Date.now()};
    await request(app.getHttpServer()).post('/visitor-activity/record').send(v).expect(404);
    await request(app.getHttpServer()).post('/visitor-activity/record').set('x-visitor-signature',signature(v,key)).send({...v,network:'1.2.3.0/24'}).expect(404);
    await request(app.getHttpServer()).post('/visitor-activity/record').set('x-visitor-signature',signature(v,key)).send({...v,ip:'1.2.3.4'}).expect(404);
    await request(app.getHttpServer()).post('/visitor-activity/record').send({payload:'x'.repeat(3000)}).expect(413);
    await request(app.getHttpServer()).post('/visitor-activity/record').type('form').send({payload:'x'.repeat(3000)}).expect(415);
    expect(updateOne).not.toHaveBeenCalled();
    await request(app.getHttpServer()).post('/visitor-activity/record').set('x-visitor-signature',signature(v,key)).send(v).expect(204);
    const [filter,op]=updateOne.mock.calls[0];
    expect(filter['events.'+(PER_DAY-1)]).toEqual({$exists:false});
    expect(filter.$and[0].$or[1]).toEqual({[Object.keys(op.$inc)[0]]:{$lt:PER_MINUTE}});
    expect(filter.$and[1].$or[1]).toEqual({[Object.keys(op.$inc)[1]]:{$lt:PER_HOUR}});
    expect(filter['events.replayDigest']).toEqual({$ne:op.$push.events.replayDigest});
    expect(op.$push.events).toEqual({at:expect.any(Date),route:'home',referral:'direct-or-hidden',country:null,network:null,replayDigest:expect.stringMatching(/^[0-9a-f]{64}$/)});
    expect(op.$push.events.replayDigest).not.toBe(signature(v,key));
  });
});
